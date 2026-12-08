import { getActivePromptRun } from "../prompt-run-registry";
import { emitRoomPresence, getRoom } from "../room-store";
import { getSessionMessageRouter, type SessionMessageRouter } from "../session-message-router";
import { getActiveTeamPromptContext } from "../team-prompt-context";
import { bumpRoomStopGeneration } from "./active-control";

export interface StopRoomActivityResult {
  stopped: true;
  abortedSessionIds: string[];
  cancelledCommandIds: string[];
  abortedControllers: number;
}

/**
 * Immediately stop active free-form room activity (routing, multi-stage discussions,
 * pending @handoff chains, and running member turns).
 *
 * When `targetSessionId` is provided, only that member's active room turn is aborted.
 * When omitted, all active free-form activity in the room is halted.
 */
export async function stopRoomActivity(
  roomId: string,
  options: {
    targetSessionId?: string;
    router?: Pick<SessionMessageRouter, "cancelCommand" | "abortSessionRun">;
  } = {},
): Promise<StopRoomActivityResult> {
  const room = getRoom(roomId);
  const router = options.router ?? getSessionMessageRouter();
  if (options.targetSessionId && !room.members.some((member) => member.binding.sessionId === options.targetSessionId)) {
    throw new Error("目标成员不在当前群聊中。");
  }

  // 1. Fence late handoffs/callbacks and abort any in-flight router/discussion AbortControllers.
  const { commands, abortedControllers } = bumpRoomStopGeneration(roomId, options.targetSessionId);

  const cancelledCommandIds: string[] = [];
  const abortedSessionIds = new Set<string>();
  const targetSessions = options.targetSessionId
    ? [options.targetSessionId]
    : room.members.map((member) => member.binding.sessionId);
  const ownedRuns = targetSessions.flatMap((sessionId) => {
    const active = getActivePromptRun(sessionId);
    return active?.source === "room" && active.roomContext?.roomId === roomId && !getActiveTeamPromptContext(sessionId)
      ? [{ sessionId, runId: active.runId }]
      : [];
  });

  for (const sessionId of targetSessions) {
    emitRoomPresence(roomId, {
      sessionId,
      messageId: commands.find((item) => item.sessionId === sessionId)?.messageId ?? "stop",
      status: "completed",
      detail: "已停止回复",
    });
  }
  // 2. Cancel every tracked room command (covers queued + running commands).
  await Promise.allSettled(commands.map(async (entry) => {
    try {
      await router.cancelCommand(entry.commandId);
      cancelledCommandIds.push(entry.commandId);
      abortedSessionIds.add(entry.sessionId);
    } catch {
      // Fallback to direct session abort below if the command already left the queue.
    }
  }));

  // 3. Also abort any live prompt run currently executing for this room on target members.
  await Promise.allSettled(ownedRuns.map(async ({ sessionId, runId }) => {
    try {
      const receipt = await router.abortSessionRun({ targetSessionId: sessionId, expectedRunId: runId });
      if (receipt.status !== "idle") abortedSessionIds.add(sessionId);
    } catch {
      // Ignore already-idle races.
    }
  }));

  return {
    stopped: true,
    abortedSessionIds: [...abortedSessionIds],
    cancelledCommandIds,
    abortedControllers,
  };
}
