import type { CollaborationRoomV3, PlanTaskDraft, TeamTask, TeamTaskReviewPolicy } from "../team-types";

export function resolvePlanDependency(runId: string, dependency: string, taskIds: ReadonlySet<string>): string {
  const qualified = `${runId}:${dependency}`;
  return taskIds.has(dependency) || !taskIds.has(qualified) ? dependency : qualified;
}

export function normalizePlanTaskFields<T extends Partial<Omit<PlanTaskDraft, "id" | "reviewRequired">>>(
  fields: T, runId: string, taskIds: ReadonlySet<string>,
): T {
  return {
    ...fields,
    ...(fields.requiredCapabilities === undefined ? {} : {
      requiredCapabilities: fields.requiredCapabilities.map((capability) => capability.trim().toLowerCase()),
    }),
    ...(fields.dependsOn === undefined ? {} : {
      dependsOn: fields.dependsOn.map((dependency) => resolvePlanDependency(runId, dependency, taskIds)),
    }),
    ...(fields.priority === undefined ? {} : { priority: Math.max(-100, Math.min(100, Math.floor(fields.priority))) }),
  };
}

export function draftReviewPolicy(required: boolean, reviewerMemberIds: readonly string[]): TeamTaskReviewPolicy {
  return required
    ? { required: true, reviewerMemberIds: [...reviewerMemberIds], minimumApprovals: 1 }
    : { required: false, reviewerMemberIds: [], minimumApprovals: 0 };
}

export function buildPlanTask(
  runId: string, draft: PlanTaskDraft, taskIds: ReadonlySet<string>,
  coordination: Pick<CollaborationRoomV3["coordination"], "maxTaskAttempts" | "requireReviewForCodeChanges" | "defaultReviewerMemberIds">,
  now: number,
): TeamTask {
  const fields = normalizePlanTaskFields({
    title: draft.title, description: draft.description, acceptanceCriteria: draft.acceptanceCriteria,
    requiredCapabilities: draft.requiredCapabilities, dependsOn: draft.dependsOn, priority: draft.priority ?? 0,
    ...(draft.preferredMemberId ? { preferredMemberId: draft.preferredMemberId } : {}),
    ...(draft.risk === undefined ? {} : { risk: draft.risk }),
  }, runId, taskIds);
  const required = draft.reviewRequired ?? (coordination.requireReviewForCodeChanges && coordination.defaultReviewerMemberIds.length > 0);
  return {
    schemaVersion: 1,
    ...fields,
    id: `${runId}:${draft.id}`,
    teamRunId: runId,
    status: "pending",
    assignmentMode: "auto",
    attempt: 0,
    maxAttempts: coordination.maxTaskAttempts,
    reviewPolicy: draftReviewPolicy(required, coordination.defaultReviewerMemberIds),
    reviewRound: 0,
    createdAt: now,
    updatedAt: now,
  };
}
