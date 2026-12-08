import { randomUUID } from "node:crypto";
import { getRpcSession } from "../rpc-manager";
import { dispatchRoomChat } from "../room-chat";
import { findRoomMessage, getRoom, listRoomMessages, readRoomMessageFullContent } from "../room-store";
import { getSessionMessageRouter, type SessionMessageRouter } from "../session-message-router";
import { TeamError } from "../team-errors";
import { getTeamRunStore } from "../team-run-store";
import { captureRoomStopSnapshot, reserveRoomRegeneration } from "./active-control";

export interface RegenerateRoomMessageInput {
  sessionId: string;
  messageId: string;
  targetMemberId?: string;
  requestId?: string;
  router?: SessionMessageRouter;
}

export interface RegenerateRoomMessageResult {
  roomId: string;
  messageId: string;
  sourceMessageId: string;
  memberId: string;
  sessionId: string;
  commandId: string;
  status: string;
}

const TERMINAL_RUN_PHASES = new Set(["completed", "cancelled", "failed"]);

export async function regenerateRoomMessage(
  roomId: string,
  input: RegenerateRoomMessageInput,
): Promise<RegenerateRoomMessageResult> {
  const room = getRoom(roomId);
  const authorized = room.members.some((member) => member.binding.sessionId === input.sessionId);
  if (!authorized) {
    throw new TeamError("TEAM_INVALID_CONTEXT", "你不在这个群聊中。");
  }
  if (input.requestId !== undefined && (typeof input.requestId !== "string" || !/^[\w-]{8,120}$/.test(input.requestId))) {
    throw new TeamError("TEAM_INVALID_INPUT", "重新生成请求标识无效。");
  }
  const activeRun = getTeamRunStore()
    .listTeamRuns(roomId, { includeTerminal: false, limit: 20 })
    .find((run) => !TERMINAL_RUN_PHASES.has(run.phase));
  if (activeRun) {
    throw new TeamError("TEAM_REVISION_CONFLICT", "当前有正在运行的团队任务，请等待任务结束或先停止任务后再重新生成。");
  }

  const targetMessage = findRoomMessage(roomId, input.messageId);
  if (!targetMessage) {
    throw new TeamError("TEAM_INVALID_INPUT", "未找到要重新生成的消息。");
  }

  const member = input.targetMemberId
    ? room.members.find((candidate) => candidate.memberId === input.targetMemberId)
    : room.members.find(
      (candidate) => (targetMessage.author.memberId && candidate.memberId === targetMessage.author.memberId)
        || candidate.binding.sessionId === targetMessage.author.id,
    );
  if (!member) {
    throw new TeamError("TEAM_INVALID_INPUT", "未找到对应的群成员，无法重新生成。");
  }
  if (getRpcSession(member.binding.sessionId)?.isRunning()) {
    throw new TeamError("TEAM_REVISION_CONFLICT", `${member.profile.name} 正在回复中，请稍候或先停止当前回复。`);
  }

  let sourceMessage = targetMessage.replyTo ? findRoomMessage(roomId, targetMessage.replyTo) : undefined;
  if (!sourceMessage) {
    const history = listRoomMessages(roomId, { beforeSeq: targetMessage.seq, limit: 100 });
    sourceMessage = [...history].reverse().find((item) => item.author.kind === "user")
      ?? [...history].reverse().find((item) => item.author.kind !== "system")
      ?? targetMessage;
  }

  const fullContent = readRoomMessageFullContent(roomId, sourceMessage);
  const isSameAuthor = (targetMessage.author.memberId && targetMessage.author.memberId === member.memberId)
    || targetMessage.author.id === member.binding.sessionId;
  const turnDirective = isSameAuthor
    ? "用户请求你重新生成刚才的回复。请结合最新群聊上下文给出更清晰、准确、更有洞察的新回复，不要机械复述上一条。"
    : "用户指定请你从你的专业视角针对这条群聊消息给出独立回答。";
  const requestId = input.requestId ?? randomUUID();
  const scope = `${targetMessage.id}:${member.memberId}`;
  const prefix = `room-regen:${roomId}:${scope}:`;
  const correlationId = `${prefix}${requestId}`;
  const router = input.router ?? getSessionMessageRouter();
  const stopSnapshot = captureRoomStopSnapshot(roomId);
  const release = reserveRoomRegeneration(roomId, scope);
  if (!release) throw new TeamError("TEAM_REVISION_CONFLICT", "这条回复已有重新生成请求在处理。");
  try {
    if (await router.hasOtherPendingSubmission(member.binding.sessionId, prefix, correlationId)) {
      throw new TeamError("TEAM_REVISION_CONFLICT", "这条回复已有重新生成请求在排队。");
    }
    const dispatch = await dispatchRoomChat(roomId, {
      messageId: sourceMessage.id,
      content: fullContent,
      authorName: sourceMessage.author.name,
      targetSessionIds: [member.binding.sessionId],
      replyTo: sourceMessage.id,
      correlationId,
      idempotencyKey: correlationId,
      stopSnapshot,
      onSettled: release,
      allowDuplicateReply: true,
      autoRound: 0,
      maxAutoRounds: 0,
      suppressAutoMentions: true,
      fullWindowLimit: 16,
      turnDirective,
      router,
    });

    const sent = dispatch.dispatched[0];
    if (!sent) throw new TeamError("TEAM_INVALID_CONTEXT", dispatch.skipped[0]?.reason ?? "无法重新派发该成员回复。");

    return {
      roomId,
      messageId: targetMessage.id,
      sourceMessageId: sourceMessage.id,
      memberId: member.memberId,
      sessionId: sent.sessionId,
      commandId: sent.commandId,
      status: sent.status,
    };
  } catch (error) {
    release();
    throw error;
  }
}
