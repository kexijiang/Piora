import { getRpcSession } from "./rpc-manager";
import { appendRoomMessage, assertRoomSessionIsolated, emitRoomPresence, findRoomMessage, getRoom, listRoomMessages } from "./room-store";
import { ensureRoomSessionIsolation } from "./room-session-isolation";
import { isRoomContextLimit } from "./rooms/context-errors";
import { resolveExplicitRoomChatTargets } from "./room-chat-routing";
import {
  getSessionMessageRouter,
  type SessionMessageRouter,
  type SessionMessageRouterError,
} from "./session-message-router";
import type { DispatchReceipt, SessionCommandEvent, SessionCommandStatus, SessionMessageImage } from "./session-message-types";
import type { CollaborationRoom, RoomMember, RoomMessage } from "./room-types";
import { capturedRoomGeneration, captureRoomStopSnapshot, isRoomGenerationStale, registerRoomCommand, type RoomStopSnapshot } from "./rooms/active-control";
import { advanceMemberDeliveredSeq, buildRoomChatTurnMessage } from "./rooms/chat-context";
import { loadRoomImagesForDispatch } from "./rooms/images";

const DEFAULT_ROOM_AUTO_ROUNDS = 6;
const MAX_ROOM_AUTO_ROUNDS = 8;

export interface RoomChatDispatchResult {
  dispatched: Array<{ sessionId: string; behavior: "prompt" | "next_turn" | "steer"; commandId: string; status: string }>;
  skipped: Array<{ sessionId: string; reason: string; code?: string }>;
}

export function deriveRoomReplyRoutingMetadata(roomId: string, replyTo?: string): Pick<RoomMessage, "forwardDepth" | "autoRound" | "maxAutoRounds"> {
  const parent = replyTo ? findRoomMessage(roomId, replyTo) : undefined;
  return {
    forwardDepth: Math.min(MAX_ROOM_AUTO_ROUNDS + 1, (parent?.forwardDepth ?? -1) + 1),
    autoRound: Math.min(MAX_ROOM_AUTO_ROUNDS + 1, (parent?.autoRound ?? -1) + 1),
    maxAutoRounds: parent?.maxAutoRounds ?? DEFAULT_ROOM_AUTO_ROUNDS,
  };
}

function isTerminalStatus(status: SessionCommandStatus): boolean {
  return ["completed", "failed", "cancelled", "expired", "interrupted"].includes(status);
}

function relayRoomReply(
  router: SessionMessageRouter,
  room: CollaborationRoom,
  member: RoomMember,
  messageId: string,
  receipt: DispatchReceipt,
  unregisterCommand: ReturnType<typeof registerRoomCommand>,
  options: {
    generation: number;
    suppressAutoMentions?: boolean;
    minSharedSeq?: number;
    onSettled?: (sessionId: string, status: "completed" | "error" | "aborted") => void;
  },
): void {
  const { commandId, status: initialStatus } = receipt;
  let settled = false;
  let unsubscribe = () => {};

  const finish = (status: "completed" | "error" | "aborted", detail?: string, promptRunId?: string) => {
    if (settled) return;
    settled = true;
    unsubscribe();
    const explicitReplyAttempted = unregisterCommand();
    const stoppedByUser = status === "aborted" || isRoomGenerationStale(room.id, options.generation, member.sessionId);
    if (stoppedByUser) {
      emitRoomPresence(room.id, { sessionId: member.sessionId, messageId, status: "completed", detail: "已停止回复" });
      options.onSettled?.(member.sessionId, "aborted");
      return;
    }
    if (status === "completed") {
      const alreadyShared = listRoomMessages(room.id).some((message) => (
        message.author.id === member.sessionId
        && message.replyTo === messageId
        && (options.minSharedSeq === undefined || message.seq > options.minSharedSeq)
        && (!promptRunId || !message.promptRunId || message.promptRunId === promptRunId)
      ));
      if (!explicitReplyAttempted && !alreadyShared && !receipt.idempotent) {
        const content = getRpcSession(member.sessionId)?.inner.getLastAssistantText()?.trim();
        if (content) {
          const reply = appendRoomMessage(room.id, {
            authorKind: "session",
            authorId: member.sessionId,
            authorName: member.name,
            content,
            replyTo: messageId,
            correlationId: `room-command:${commandId}:reply`,
            promptRunId,
            ...deriveRoomReplyRoutingMetadata(room.id, messageId),
          });
          if (!options.suppressAutoMentions && !isRoomGenerationStale(room.id, options.generation, member.sessionId)) {
            void dispatchExplicitRoomMentions(room.id, reply, router).catch((error) => {
              emitRoomPresence(room.id, {
                sessionId: member.sessionId,
                messageId: reply.id,
                status: "error",
                detail: error instanceof Error ? error.message : String(error),
              });
            });
          }
        }
      }
    }
    if (status === "error") {
      // Presence disappears on refresh. Keep an actionable failure in the same
      // durable conversation as the original request, including intake failures.
      const correlationId = `room-command:${commandId}:error`;
      if (!listRoomMessages(room.id).some((message) => message.correlationId === correlationId)) {
        appendRoomMessage(room.id, {
          authorKind: "system", authorId: "piora", authorName: "Piora",
          content: isRoomContextLimit(detail ?? "")
            ? `${member.name} 的输入超出模型限制。请在「成员」中展开「${member.name}」，选择「压缩上下文」。如果模型无法完成压缩，可用「本地精简」。若单条消息过长，请拆分后重新发送。`
            : `${member.name} 处理消息失败：${(detail || "Agent 处理失败").slice(0, 4000)}\n\n处理上述问题后，可重新发送原请求。`,
          replyTo: messageId, correlationId,
        });
      }
    }
    emitRoomPresence(room.id, { sessionId: member.sessionId, messageId, status, detail });
    options.onSettled?.(member.sessionId, status);
  };

  const handleEvent = (event: SessionCommandEvent) => {
    if (event.commandId !== commandId) return;
    if (event.type === "command_completed") finish("completed", undefined, event.runId);
    else if (event.type === "command_cancelled") {
      finish(isRoomGenerationStale(room.id, options.generation, member.sessionId) ? "aborted" : "error", event.errorMessage || "Agent 处理已取消");
    } else if (["command_failed", "command_expired", "command_interrupted"].includes(event.type)) {
      finish(isRoomGenerationStale(room.id, options.generation, member.sessionId) ? "aborted" : "error", event.errorMessage || "Agent 处理失败");
    }
  };

  unsubscribe = router.subscribeEvents(member.sessionId, handleEvent);
  if (initialStatus === "completed") finish("completed", undefined, receipt.runId);
  else if (initialStatus === "cancelled") finish(isRoomGenerationStale(room.id, options.generation, member.sessionId) ? "aborted" : "error", "Agent 处理已取消");
  else if (isTerminalStatus(initialStatus)) finish("error", "Agent 处理失败");
  else {
    void router.getCommand(commandId).then((command) => {
      if (command.status === "completed") finish("completed", undefined, command.runId);
      else if (command.status === "cancelled") {
        finish(isRoomGenerationStale(room.id, options.generation, member.sessionId) ? "aborted" : "error", command.errorMessage || "Agent 处理已取消");
      } else if (isTerminalStatus(command.status)) finish("error", command.errorMessage || "Agent 处理失败");
    }).catch(() => {
      // The event subscription remains authoritative if the status snapshot races persistence.
    });
  }
}

export async function dispatchRoomChat(
  roomId: string,
  input: {
    messageId: string;
    content: string;
    authorName?: string;
    authorSessionId?: string;
    targetSessionIds?: string[];
    attempt?: number;
    replyTo?: string;
    correlationId?: string;
    forwardDepth?: number;
    autoRound?: number;
    maxAutoRounds?: number;
    router?: SessionMessageRouter;
    intake?: boolean;
    clarificationOnly?: boolean;
    delivery?: "next_turn" | "steer";
    turnDirective?: string;
    fullWindowLimit?: number;
    suppressAutoMentions?: boolean;
    idempotencyKey?: string;
    allowDuplicateReply?: boolean;
    stopSnapshot?: RoomStopSnapshot;
    images?: SessionMessageImage[];
    onSettled?: (sessionId: string, status: "completed" | "error" | "aborted") => void;
  },
): Promise<RoomChatDispatchResult> {
  const stopSnapshot = input.stopSnapshot ?? captureRoomStopSnapshot(roomId);
  const previousRoom = getRoom(roomId);
  const room = ensureRoomSessionIsolation(roomId);
  const remappedTargets = input.targetSessionIds?.map((sessionId) => {
    const memberId = previousRoom.members.find((member) => member.sessionId === sessionId)?.memberId;
    return room.members.find((member) => member.memberId === memberId)?.sessionId ?? sessionId;
  });
  const requested = new Set(remappedTargets?.filter(Boolean));
  const fallbackId = room.coordination.coordinatorSessionId ?? room.members[0]?.sessionId;
  if (requested.size === 0 && fallbackId) requested.add(fallbackId);

  const result: RoomChatDispatchResult = { dispatched: [], skipped: [] };
  const forwardDepth = Math.max(0, Math.floor(input.forwardDepth ?? 0));
  const autoRound = Math.max(0, Math.floor(input.autoRound ?? 0));
  const maxAutoRounds = Math.max(0, Math.min(MAX_ROOM_AUTO_ROUNDS, Math.floor(input.maxAutoRounds ?? DEFAULT_ROOM_AUTO_ROUNDS)));
  if (forwardDepth > MAX_ROOM_AUTO_ROUNDS || autoRound > maxAutoRounds) {
    result.skipped.push({ sessionId: "*", reason: "Room automatic routing limit reached.", code: "ROOM_ROUTING_LIMIT" });
    return result;
  }
  const router = input.router ?? getSessionMessageRouter();
  const targets = [...requested].flatMap((sessionId) => {
    const member = room.members.find((item) => item.sessionId === sessionId);
    return member ? [{ sessionId, member }] : (result.skipped.push({ sessionId, reason: "Session is not a room member." }), []);
  });
  const maxConcurrency = Math.max(1, Math.min(16, room.coordination.maxConcurrency));
  const storedMessage = findRoomMessage(room.id, input.messageId);
  // The legacy `{ type: behavior }` command shape is normalized by the Router;
  // new Room deliveries are always queued as next_turn commands.
  const behavior = input.delivery ?? "next_turn";
  const minSharedSeq = input.allowDuplicateReply ? Math.max(0, room.nextSeq - 1) : undefined;
  for (let index = 0; index < targets.length; index += maxConcurrency) {
    const batch = targets.slice(index, index + maxConcurrency);
    const outcomes = await Promise.all(batch.map(async ({ sessionId, member }): Promise<{
      dispatched?: RoomChatDispatchResult["dispatched"][number];
      skipped?: RoomChatDispatchResult["skipped"][number];
    }> => {
      const generation = capturedRoomGeneration(stopSnapshot, sessionId);
      const canDispatch = () => !isRoomGenerationStale(roomId, generation, sessionId);
      let unregisterCommand: ReturnType<typeof registerRoomCommand> | undefined;
      const onAccepted = (commandId: string) => {
        unregisterCommand = registerRoomCommand(roomId, { commandId, sessionId, messageId: input.messageId, generation });
      };
      const stopped = () => {
        unregisterCommand?.();
        input.onSettled?.(sessionId, "aborted");
        return { skipped: { sessionId, reason: "已停止回复", code: "ROOM_STOPPED" } };
      };
      if (!canDispatch()) return stopped();
      emitRoomPresence(room.id, { sessionId, messageId: input.messageId, status: "processing" });
      try {
        assertRoomSessionIsolated(roomId, sessionId);
        const images = input.images?.length ? input.images : loadRoomImagesForDispatch(room.id, storedMessage?.images);
        const receipt = await router.dispatchSessionMessage({
          targetSessionId: sessionId,
          content: buildRoomChatTurnMessage(room, member, {
            messageId: input.messageId,
            content: input.content,
            replyTo: input.replyTo,
            correlationId: input.correlationId,
            forwardDepth,
            autoRound,
            maxAutoRounds,
            intake: input.intake,
            clarificationOnly: input.clarificationOnly,
            turnDirective: input.turnDirective,
            fullWindowLimit: input.fullWindowLimit,
          }),
          delivery: behavior,
          source: "room",
          roomContext: { roomId, messageId: input.messageId, ...(input.suppressAutoMentions ? { suppressAutomaticHandoffs: true } : {}) },
          idempotencyKey: input.idempotencyKey ?? `${roomId}:${input.messageId}:${sessionId}:${input.attempt ?? 1}`,
          ...(images?.length ? { images } : {}),
        }, { canDispatch, onAccepted });
        if (!canDispatch()) {
          if (!isTerminalStatus(receipt.status)) await router.cancelCommand(receipt.commandId);
          return stopped();
        }
        if (storedMessage?.seq) {
          advanceMemberDeliveredSeq(room.id, member.memberId, sessionId, storedMessage.seq);
        }
        if (!unregisterCommand) onAccepted(receipt.commandId);
        relayRoomReply(router, room, member, input.messageId, receipt, unregisterCommand!, {
          generation,
          suppressAutoMentions: input.suppressAutoMentions,
          minSharedSeq,
          onSettled: input.onSettled,
        });
        return { dispatched: { sessionId, behavior, commandId: receipt.commandId, status: receipt.status } };
      } catch (failure) {
        if (!canDispatch()) return stopped();
        unregisterCommand?.();
        const error = failure as SessionMessageRouterError;
        const reason = error instanceof Error ? error.message : String(error);
        emitRoomPresence(room.id, { sessionId, messageId: input.messageId, status: "error", detail: reason });
        input.onSettled?.(sessionId, "error");
        return { skipped: { sessionId, reason, ...(error?.code ? { code: error.code } : {}) } };
      }
    }));
    for (const outcome of outcomes) {
      if (outcome.dispatched) result.dispatched.push(outcome.dispatched);
      if (outcome.skipped) result.skipped.push(outcome.skipped);
    }
  }
  return result;
}

export async function dispatchExplicitRoomMentions(
  roomId: string,
  message: RoomMessage,
  router: SessionMessageRouter = getSessionMessageRouter(),
): Promise<RoomChatDispatchResult> {
  const room = getRoom(roomId);
  const explicitlyMentioned = resolveExplicitRoomChatTargets(room, message.content, {
    excludeSessionId: message.author.kind === "session" ? message.author.id : undefined,
  });
  if (explicitlyMentioned.length === 0) return { dispatched: [], skipped: [] };
  const coordinator = room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId);
  const coordinatorSessionId = coordinator?.binding.sessionId;
  const isCoordinatorMessage = message.author.kind === "session" && message.author.id === coordinatorSessionId;
  let targetSessionIds = explicitlyMentioned;
  const schedulerSkips: RoomChatDispatchResult["skipped"] = [];
  if (room.coordination.mode === "team" && message.author.kind === "session") {
    if (isCoordinatorMessage && explicitlyMentioned.length > 1) {
      targetSessionIds = [];
      schedulerSkips.push(...explicitlyMentioned.map((sessionId) => ({
        sessionId,
        reason: "协调者必须用每条只包含一名成员的 @消息逐个派工，当前消息未唤起任何成员。",
        code: "ROOM_COORDINATOR_ONE_TARGET",
      })));
    } else if (!isCoordinatorMessage && coordinatorSessionId) {
      targetSessionIds = [coordinatorSessionId];
      schedulerSkips.push(...explicitlyMentioned.filter((sessionId) => sessionId !== coordinatorSessionId).map((sessionId) => ({
        sessionId,
        reason: "团队成员的完成或协作消息先回报协调者，由协调者决定下一位智能体的启动时机。",
        code: "ROOM_COORDINATOR_SCHEDULED",
      })));
    }
  }
  if (targetSessionIds.length === 0) return { dispatched: [], skipped: schedulerSkips };
  const routed = await dispatchRoomChat(roomId, {
    messageId: message.id,
    content: message.content,
    authorName: message.author.name,
    authorSessionId: message.author.id,
    targetSessionIds,
    replyTo: message.replyTo,
    correlationId: message.correlationId ?? message.id,
    forwardDepth: message.forwardDepth,
    autoRound: message.autoRound,
    maxAutoRounds: message.maxAutoRounds,
    router,
  });
  return { dispatched: routed.dispatched, skipped: [...schedulerSkips, ...routed.skipped] };
}
