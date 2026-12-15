import { requireRoomCoordinatorBySession } from "../team-agent-api";
import { TeamError } from "../team-errors";
import { getTeamRunStore } from "../team-run-store";
import { getLocks, getRpcSession } from "../rpc/registry";
import { assertRoomSessionIsolated } from "./members";
import { listRoomTasks } from "./tasks";

export interface RoomMemberTarget {
  roomId: string;
  actor: unknown;
  memberId: string;
  expectedRevision: unknown;
}

/** Re-check after every asynchronous lookup before changing the session. */
export function requireIdleMember(target: RoomMemberTarget, expectedSession?: string) {
  const { room } = requireRoomCoordinatorBySession(target.roomId, target.actor);
  const member = room.members.find(m => m.memberId === target.memberId);
  if (!member) throw new TeamError("TEAM_MEMBER_NOT_FOUND", "未找到群成员。");
  const { sessionId, status } = member.binding;
  if (member.profile.revision !== target.expectedRevision || (expectedSession && sessionId !== expectedSession)) {
    throw new TeamError("TEAM_REVISION_CONFLICT", "成员资料已更改，请刷新后重试。");
  }
  assertRoomSessionIsolated(room.id, sessionId);
  const live = getRpcSession(sessionId);
  if (status !== "ready" || live?.isRunning() || [...getLocks().keys()].some(key => key.endsWith(`:${sessionId}`))
    || listRoomTasks(room.id).some(t => t.assignedTo === sessionId && ["leased", "running"].includes(t.status))
    || getTeamRunStore().listTeamRuns(room.id, { includeTerminal: false, limit: 1 }).length) {
    throw new TeamError("TEAM_INVALID_TRANSITION", "请等成员准备就绪、当前任务结束后重试。");
  }
  return { room, member, live };
}
