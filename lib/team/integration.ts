import { TeamError } from "../team-errors";
import type {
  CollaborationRoomV3, RoomMemberV3, TeamArtifactReference, TeamPlanRevisionOp, TeamRunEvent, TeamRunState, TeamTask,
} from "../team-types";
import { buildPlanTask } from "./plan-task";
import { topologicalTaskOrder } from "./plan-validation";
import { truncateUtf8 } from "./utf8";

const INTEGRATION_SLUG = "__integration";
type IntegrationPlan = Extract<TeamRunEvent, { type: "plan.revised" }>;
type IntegrationSource = { task: TeamTask; artifact: TeamArtifactReference; member?: RoomMemberV3 };

export function integrationTaskId(runId: string): string {
  return `${runId}:${INTEGRATION_SLUG}`;
}

function integrationSources(state: TeamRunState, room: CollaborationRoomV3, taskIds: readonly string[]): IntegrationSource[] {
  return taskIds.flatMap((taskId) => {
    const task = state.tasks[taskId];
    if (!task || task.status !== "completed") return [];
    return (task.submission?.artifactIds ?? []).flatMap((id) => {
      const artifact = state.artifacts[id];
      if (artifact?.kind !== "commit" && artifact?.kind !== "patch") return [];
      return [{ task, artifact, member: room.members.find((candidate) => candidate.memberId === artifact.memberId) }];
    });
  });
}

function sourceReference({ artifact, member }: IntegrationSource) {
  return {
    memberId: artifact.memberId,
    member: member?.profile.name ?? artifact.memberId,
    kind: artifact.kind,
    branch: artifact.commit?.branch ?? member?.binding.worktreeBranch,
    hash: artifact.commit?.hash ?? (artifact.kind === "commit" ? artifact.name : undefined),
    storedPath: artifact.storedPath,
    summary: artifact.summary,
  };
}

export function planIntegration(state: TeamRunState, room: CollaborationRoomV3, now = state.updatedAt): IntegrationPlan | undefined {
  if (!state.plan) return undefined;
  const tasks = Object.values(state.tasks);
  const taskId = integrationTaskId(state.id);
  if (tasks.some((task) => task.id === taskId || task.kind === "integration" || task.requiredCapabilities.includes("integration"))) return undefined;
  if (tasks.some((task) => task.status !== "completed" && task.status !== "skipped")) return undefined;
  const taskIds = new Set(state.plan.taskIds);
  const sources = integrationSources(state, room, topologicalTaskOrder(tasks, taskIds));
  const hasWorktreeArtifact = sources.some(({ artifact, member }) => artifact.commit?.branch || member?.profile.workspacePolicy.mode === "dedicated_worktree");
  if (!hasWorktreeArtifact || !sources.some(({ member }) => member?.profile.workspacePolicy.integration === "coordinator_integrates")) return undefined;
  const specialist = room.members.find((member) => member.binding.status === "ready"
    && member.profile.workspacePolicy.mode !== "read_only" && member.profile.capabilities.includes("integration"));
  const coordinator = room.members.find((member) => member.memberId === state.coordinatorMemberId && member.profile.workspacePolicy.mode !== "read_only");
  const target = specialist ?? coordinator;
  const reviewerMemberIds = room.coordination.defaultReviewerMemberIds.filter((id) => id !== target?.memberId);
  const reviewRequired = room.coordination.requireReviewForCodeChanges && reviewerMemberIds.length > 0;
  const sourceLines = sources.map((source) => {
    const { member, branch, hash, kind, summary } = sourceReference(source);
    return `- ${member} · ${branch ?? "当前分支"} · ${hash ?? kind} · ${truncateUtf8(summary, 200)}`;
  });
  const draft = {
    id: INTEGRATION_SLUG,
    kind: "integration",
    title: "集成各成员的改动",
    description: truncateUtf8([
      `目标工作区：${target?.binding.cwd ?? room.workspace.path}`,
      "按依赖顺序集成以下产物，完整引用见执行上下文。",
      ...sourceLines,
    ].join("\n"), 64 * 1024),
    acceptanceCriteria: [
      "所有列出的 commit/patch 已应用到目标工作区，冲突已解决",
      "在目标工作区运行了项目的验证命令并通过",
      "发布最终 commit 产物",
    ],
    requiredCapabilities: ["integration"],
    dependsOn: [...new Set(sources.map(({ task }) => task.id))],
    ...(target ? { preferredMemberId: target.memberId } : {}),
    reviewRequired,
  } satisfies Extract<TeamPlanRevisionOp, { op: "add_task" }>["task"];
  const task = buildPlanTask(state.id, draft, taskIds, { ...room.coordination, defaultReviewerMemberIds: reviewerMemberIds }, now);
  return {
    type: "plan.revised",
    revision: state.plan.revision + 1,
    reason: "集成已完成任务的代码产物",
    ops: [{ op: "add_task", task: draft }],
    addedTasks: [{ ...task, kind: "integration", reviewPolicy: { ...task.reviewPolicy, reviewerMemberIds } }],
  };
}

export function buildIntegrationContextLines(
  state: TeamRunState, room: CollaborationRoomV3, task: TeamTask, member: RoomMemberV3,
): string[] {
  return [
    "Integration inputs (use the listed worktree commits or stored patch files):",
    ...integrationSources(state, room, task.dependsOn).map((source) => JSON.stringify({
      ...sourceReference(source), taskId: source.task.id, changedPaths: source.task.submission?.handoff?.changedPaths ?? [],
    })),
    `Integration target workspace: ${member.binding.cwd ?? room.workspace.path}`,
    "Apply the commits one at a time with cherry-pick, or apply the stored patches in the target workspace.",
    "Use both contributors' handoffs to understand and resolve any conflicts.",
    "Run the project verification commands after applying all changes. Publish the final commit through publish_artifact(kind=\"commit\") and include the returned artifact ID and runtime verification evidence IDs in submit_task.",
  ];
}

export function assertIntegrationDelivery(state: TeamRunState, task: TeamTask): void {
  const attempt = Object.values(state.activeDispatches).findLast((dispatch) => (
    dispatch.purpose === "task" && dispatch.taskId === task.id && dispatch.attempt === task.attempt && dispatch.memberId === task.assignedMemberId
  ));
  const verified = task.submission?.evidenceIds.some((id) => {
    const evidence = state.evidence[id];
    return evidence?.source === "runtime" && evidence.kind === "verification" && evidence.exitCode === 0
      && attempt !== undefined && evidence.createdAt >= attempt.requestedAt;
  });
  if (!verified) throw new TeamError("TEAM_EVIDENCE_REQUIRED", "Integration requires successful runtime verification from the current attempt.");
  if (!task.submission?.artifactIds.some((id) => state.artifacts[id]?.kind === "commit")) {
    throw new TeamError("TEAM_EVIDENCE_REQUIRED", "Integration requires a final commit artifact.");
  }
}
