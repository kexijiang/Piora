import { resolve } from "node:path";
import type { CollaborationRoomV3, RoomMemberV3, TeamDispatchState, TeamRunState, TeamTask } from "../team-types";

export function activeDispatch(dispatch: TeamDispatchState): boolean {
  return ["requested", "accepted", "queued", "running"].includes(dispatch.status);
}

export function dispatchOccupiesMember(state: TeamRunState, dispatch: TeamDispatchState): boolean {
  return activeDispatch(dispatch)
    && (dispatch.purpose !== "task" || state.tasks[dispatch.taskId]?.lease?.dispatchId === dispatch.dispatchId);
}

export function memberLoad(state: TeamRunState, memberId: string): number {
  return Object.values(state.activeDispatches).filter((dispatch) => dispatch.memberId === memberId && dispatchOccupiesMember(state, dispatch)).length;
}

function capabilityScore(task: TeamTask, member: RoomMemberV3, state: TeamRunState): number {
  if (member.binding.status !== "ready" || memberLoad(state, member.memberId) > 0) return Number.NEGATIVE_INFINITY;
  if (task.kind === "integration" && member.profile.workspacePolicy.mode === "read_only") return Number.NEGATIVE_INFINITY;
  const available = new Set(member.profile.capabilities);
  const matched = task.requiredCapabilities.filter((capability) => available.has(capability)).length;
  if (task.assignmentMode === "fixed" && task.preferredMemberId !== member.memberId) return Number.NEGATIVE_INFINITY;
  const coverage = task.requiredCapabilities.length === 0 ? 1 : matched / task.requiredCapabilities.length;
  const preferred = task.preferredMemberId === member.memberId ? 50 : 0;
  const previous = task.history?.at(-1);
  const rework = previous?.outcome === "changes_requested" && previous.memberId === member.memberId ? 60 : 0;
  const roleFit = member.profile.role === "worker" ? 20 : member.profile.role === "coordinator" ? 5 : 0;
  const workspace = member.profile.workspacePolicy.mode === "dedicated_worktree" ? 20 : 5;
  return coverage * 100 + preferred + rework + roleFit + workspace - memberLoad(state, member.memberId) * 40;
}

function normalizedWorkspace(member: RoomMemberV3): string | undefined {
  const cwd = member.binding.cwd ?? member.binding.projectRoot;
  if (!cwd) return undefined;
  const normalized = resolve(cwd);
  return process.platform === "win32" ? normalized.toLocaleLowerCase() : normalized;
}

function hasWorkspaceConflict(room: CollaborationRoomV3, state: TeamRunState, candidate: RoomMemberV3): boolean {
  if (candidate.profile.workspacePolicy.mode === "read_only") return false;
  const target = normalizedWorkspace(candidate);
  if (!target) return false;
  for (const dispatch of Object.values(state.activeDispatches)) {
    if (dispatch.purpose !== "task" || !dispatchOccupiesMember(state, dispatch) || dispatch.memberId === candidate.memberId) continue;
    const holder = room.members.find((member) => member.memberId === dispatch.memberId);
    if (holder && holder.profile.workspacePolicy.mode !== "read_only" && normalizedWorkspace(holder) === target) return true;
  }
  return false;
}

export function chooseTaskMember(room: CollaborationRoomV3, state: TeamRunState, task: TeamTask): RoomMemberV3 | undefined {
  const availableMembers = room.members
    .map((member) => ({ member, score: hasWorkspaceConflict(room, state, member) ? Number.NEGATIVE_INFINITY : capabilityScore(task, member, state) }))
    .filter((candidate) => Number.isFinite(candidate.score));
  const failures = new Map<string, number>();
  for (const attempt of task.history ?? []) {
    if (["failed", "interrupted", "dispatch_failed"].includes(attempt.outcome)) {
      failures.set(attempt.memberId, (failures.get(attempt.memberId) ?? 0) + 1);
    }
  }
  const freshMembers = availableMembers.filter(({ member }) => (failures.get(member.memberId) ?? 0) < 2);
  const leastFailures = Math.min(...availableMembers.map(({ member }) => failures.get(member.memberId) ?? 0));
  const candidates = task.assignmentMode === "fixed" || availableMembers.length <= 1 ? availableMembers
    : freshMembers.length > 0 ? freshMembers
      : availableMembers.filter(({ member }) => failures.get(member.memberId) === leastFailures);
  const exactMatches = task.requiredCapabilities.length === 0 ? candidates : candidates.filter(({ member }) => {
    const available = new Set(member.profile.capabilities);
    return task.requiredCapabilities.every((capability) => available.has(capability));
  });
  // Capability tags rank automatic assignments, but they must not make a
  // newly-created team unusable. Prefer an exact specialist whenever one is
  // available, then fall back to a ready generalist without asking the user
  // to edit low-level profile metadata.
  return (exactMatches.length > 0 ? exactMatches : candidates)
    .sort((left, right) => right.score - left.score
      || memberLoad(state, left.member.memberId) - memberLoad(state, right.member.memberId)
      || left.member.joinedAt - right.member.joinedAt
      || left.member.memberId.localeCompare(right.member.memberId))[0]?.member;
}
