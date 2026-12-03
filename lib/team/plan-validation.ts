import { TeamError } from "../team-errors";
import { TEAM_DEFAULTS, type CollaborationRoomV3, type TeamPlan, type TeamTask } from "../team-types";
import { requireText } from "./validation";

const TASK_ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,199}$/;

export function validateTaskShape(task: TeamTask, runId: string): void {
  if (!TASK_ID_PATTERN.test(task.id) || task.id.startsWith("__")) {
    throw new TeamError("TEAM_INVALID_PLAN", `Invalid task id: ${task.id}.`);
  }
  if (task.teamRunId !== runId) throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} targets another run.`);
  requireText(task.title, `Task ${task.id} title`, 240 * 4);
  requireText(task.description, `Task ${task.id} description`, 64 * 1024);
  if (!Array.isArray(task.acceptanceCriteria) || task.acceptanceCriteria.length === 0
    || task.acceptanceCriteria.some((criterion) => !criterion.trim())) {
    throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} requires non-empty acceptance criteria.`);
  }
  if (!Number.isInteger(task.attempt) || task.attempt < 0 || !Number.isInteger(task.maxAttempts) || task.maxAttempts < 1) {
    throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} has invalid attempt limits.`);
  }
  if (task.risk !== undefined && !["low", "medium", "high"].includes(task.risk)) {
    throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} has an invalid risk level.`);
  }
  if (task.attempt > task.maxAttempts) throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} exceeds maxAttempts.`);
  if (task.reviewPolicy.minimumApprovals < 0
    || task.reviewPolicy.minimumApprovals > task.reviewPolicy.reviewerMemberIds.length
    || (task.reviewPolicy.required && task.reviewPolicy.minimumApprovals < 1)) {
    throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} has an invalid review policy.`);
  }
}

export interface ValidatedTeamPlan {
  plan: TeamPlan;
  tasks: TeamTask[];
  topologicalTaskIds: string[];
}

function resolvePlanTasks(plan: TeamPlan, tasks: readonly TeamTask[]): TeamTask[] {
  const actualTasks = tasks.length > 0
    ? [...tasks]
    : plan.taskIds.map((id) => { throw new TeamError("TEAM_INVALID_PLAN", `Task definition is missing for ${id}.`); });
  if (actualTasks.length === 0 || actualTasks.length > TEAM_DEFAULTS.maxTasks) {
    throw new TeamError("TEAM_INVALID_PLAN", `A Team plan must contain 1-${TEAM_DEFAULTS.maxTasks} tasks.`);
  }
  return actualTasks;
}

function validatePlanMembersAndTasks(
  plan: TeamPlan,
  tasks: readonly TeamTask[],
  room: Pick<CollaborationRoomV3, "members">,
  runId?: string,
): Set<string> {
  const memberIds = new Set(room.members.map((member) => member.memberId));
  if (!memberIds.has(plan.submittedByMemberId)) throw new TeamError("TEAM_MEMBER_NOT_FOUND", "Plan submitter is not a room member.");
  const taskIds = new Set<string>();
  for (const task of tasks) {
    validateTaskShape(task, runId ?? task.teamRunId);
    if (taskIds.has(task.id)) throw new TeamError("TEAM_INVALID_PLAN", `Duplicate task id: ${task.id}.`);
    taskIds.add(task.id);
    if (task.preferredMemberId && !memberIds.has(task.preferredMemberId)) {
      throw new TeamError("TEAM_MEMBER_NOT_FOUND", `Preferred member for ${task.id} is not in the room.`);
    }
    for (const reviewerId of task.reviewPolicy.reviewerMemberIds) {
      if (!memberIds.has(reviewerId)) throw new TeamError("TEAM_MEMBER_NOT_FOUND", `Reviewer for ${task.id} is not in the room.`);
      if (reviewerId === task.preferredMemberId) throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} cannot be reviewed by its preferred assignee.`);
    }
  }
  return taskIds;
}

export function topologicalTaskOrder(tasks: readonly TeamTask[], taskIds: ReadonlySet<string>): string[] {
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const task of tasks) {
    const dependencies = new Set(task.dependsOn);
    if (dependencies.size !== task.dependsOn.length) throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} contains duplicate dependencies.`);
    if (dependencies.has(task.id)) throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} cannot depend on itself.`);
    for (const dependencyId of dependencies) {
      if (!taskIds.has(dependencyId)) throw new TeamError("TEAM_INVALID_PLAN", `Task ${task.id} has unknown dependency ${dependencyId}.`);
      outgoing.set(dependencyId, [...(outgoing.get(dependencyId) ?? []), task.id]);
    }
    indegree.set(task.id, dependencies.size);
  }
  const queue = tasks.filter((task) => indegree.get(task.id) === 0).map((task) => task.id);
  const ordered: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    ordered.push(id);
    for (const next of outgoing.get(id) ?? []) {
      const degree = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, degree);
      if (degree === 0) queue.push(next);
    }
  }
  if (ordered.length !== tasks.length) throw new TeamError("TEAM_INVALID_PLAN", "Team plan contains a dependency cycle.");
  return ordered;
}

function validateSuccessCriteria(plan: TeamPlan): void {
  const criterionIds = new Set<string>();
  for (const criterion of plan.successCriteria) {
    if (!criterion.id.trim() || !criterion.description.trim() || criterionIds.has(criterion.id)) {
      throw new TeamError("TEAM_INVALID_PLAN", "Success criteria require unique ids and descriptions.");
    }
    criterionIds.add(criterion.id);
  }
}

export function validateTeamPlan(
  plan: TeamPlan,
  room: Pick<CollaborationRoomV3, "members">,
  tasks: readonly TeamTask[] = [],
  runId?: string,
): ValidatedTeamPlan {
  requireText(plan.objective, "Team plan objective", TEAM_DEFAULTS.maxInputBytes);
  const actualTasks = resolvePlanTasks(plan, tasks);
  const taskIds = validatePlanMembersAndTasks(plan, actualTasks, room, runId);
  if (plan.taskIds.length !== actualTasks.length || plan.taskIds.some((id, index) => id !== actualTasks[index]?.id)) {
    throw new TeamError("TEAM_INVALID_PLAN", "Plan taskIds must exactly match the supplied task order.");
  }
  const ordered = topologicalTaskOrder(actualTasks, taskIds);
  validateSuccessCriteria(plan);
  return { plan: structuredClone(plan), tasks: structuredClone(actualTasks), topologicalTaskIds: ordered };
}

export function validatePlanGraphWithoutRoom(plan: TeamPlan, tasks: readonly TeamTask[], runId: string): void {
  const memberIds = new Set<string>([plan.submittedByMemberId]);
  for (const task of tasks) {
    if (task.preferredMemberId) memberIds.add(task.preferredMemberId);
    for (const reviewerId of task.reviewPolicy.reviewerMemberIds) memberIds.add(reviewerId);
  }
  validateTeamPlan(plan, { members: [...memberIds].map((memberId) => ({ memberId })) as CollaborationRoomV3["members"] }, tasks, runId);
}
