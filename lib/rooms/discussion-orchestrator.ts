import { dispatchRoomChat } from "../room-chat";
import { appendRoomMessage, findRoomMessage, findRoomMessageByCorrelationId, getRoom, listRoomMessages } from "../room-store";
import { getRoomMemberName, type CollaborationRoom, type RoomMember, type RoomMessage } from "../room-types";
import { getSessionMessageRouter, type SessionMessageRouter } from "../session-message-router";
import { capturedRoomGeneration, captureRoomStopSnapshot, isRoomGenerationStale, registerRoomController, type RoomStopSnapshot } from "./active-control";

const STAGE_WAIT_TIMEOUT_MS = 10 * 60_000;

interface StageDispatchOutcome {
  memberId: string;
  sessionId: string;
  name: string;
  commandId?: string;
  status: "completed" | "error" | "aborted" | "skipped";
  replyText?: string;
}

function latestReplyByMember(roomId: string, sessionId: string, afterSeq: number, replyTo: string, runId?: string): RoomMessage | undefined {
  return listRoomMessages(roomId, { afterSeq: runId ? 0 : afterSeq, limit: 500 }).findLast((message) => (
    message.author.kind === "session"
    && message.author.id === sessionId
    && message.replyTo === replyTo
    && (!runId || message.promptRunId === runId)
  ));
}

async function runSingleTurnAndWait(
  roomId: string,
  member: RoomMember,
  input: {
    messageId: string;
    content: string;
    replyTo?: string;
    correlationId: string;
    turnDirective: string;
    fullWindowLimit?: number;
    attempt: number;
    router?: SessionMessageRouter;
    signal: AbortSignal;
    stopSnapshot: RoomStopSnapshot;
  },
): Promise<StageDispatchOutcome> {
  if (input.signal.aborted || isRoomGenerationStale(roomId, capturedRoomGeneration(input.stopSnapshot, member.binding.sessionId), member.binding.sessionId)) {
    return { memberId: member.memberId, sessionId: member.binding.sessionId, name: getRoomMemberName(member), status: "aborted" };
  }
  const router = input.router ?? getSessionMessageRouter();
  const beforeSeq = Math.max(0, getRoom(roomId).nextSeq - 1);
  let resolveSettled!: (status: "completed" | "error" | "aborted") => void;
  const settled = new Promise<"completed" | "error" | "aborted">((resolve) => { resolveSettled = resolve; });
  const onAbort = () => resolveSettled("aborted");
  input.signal.addEventListener("abort", onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const dispatched = await dispatchRoomChat(roomId, {
      messageId: input.messageId,
      content: input.content,
      targetSessionIds: [member.binding.sessionId],
      replyTo: input.replyTo,
      correlationId: input.correlationId,
      attempt: input.attempt,
      autoRound: 0,
      maxAutoRounds: 0,
      turnDirective: input.turnDirective,
      fullWindowLimit: input.fullWindowLimit,
      suppressAutoMentions: true,
      router,
      stopSnapshot: input.stopSnapshot,
      allowDuplicateReply: true,
      onSettled: (_sessionId, status) => resolveSettled(status),
    });
    const entry = dispatched.dispatched[0];
    if (!entry) {
      return { memberId: member.memberId, sessionId: member.binding.sessionId, name: getRoomMemberName(member), status: "skipped" };
    }
    const status = await Promise.race([
      settled,
      new Promise<"aborted">((resolve) => { timer = setTimeout(() => resolve("aborted"), STAGE_WAIT_TIMEOUT_MS); }),
    ]);
    if (status === "aborted") await router.cancelCommand(entry.commandId);
    const command = status === "completed" ? await router.getCommand(entry.commandId).catch(() => undefined) : undefined;
    const reply = status === "completed"
      ? findRoomMessageByCorrelationId(roomId, `room-command:${entry.commandId}:reply`)
        ?? latestReplyByMember(roomId, entry.sessionId, beforeSeq, input.messageId, command?.runId)
      : undefined;
    return {
      memberId: member.memberId,
      sessionId: entry.sessionId,
      name: getRoomMemberName(member),
      commandId: entry.commandId,
      status,
      replyText: reply?.content,
    };
  } finally {
    if (timer) clearTimeout(timer);
    input.signal.removeEventListener("abort", onAbort);
  }
}

function resolveOrderedMembers(room: CollaborationRoom, memberIds: readonly string[]): RoomMember[] {
  return memberIds
    .map((id) => room.members.find((member) => member.memberId === id))
    .filter((member): member is RoomMember => Boolean(member));
}

function chooseDiscussionParticipants(room: CollaborationRoom, explicitMemberIds: readonly string[], maxCount: number): RoomMember[] {
  if (explicitMemberIds.length > 0) return resolveOrderedMembers(room, explicitMemberIds).slice(0, maxCount);
  return room.members.slice(0, maxCount);
}

/**
 * Sequential ordered relay: member[0] -> member[1] -> member[2].
 * Each step waits for the previous step and automatically receives its output.
 */
export async function runRoomRelay(
  roomId: string,
  input: {
    messageId: string;
    content: string;
    memberIds: string[];
    promptHint?: string;
    router?: SessionMessageRouter;
    stopSnapshot?: RoomStopSnapshot;
  },
): Promise<{ commandIds: string[] }> {
  const room = getRoom(roomId);
  const members = resolveOrderedMembers(room, input.memberIds);
  if (members.length === 0) return { commandIds: [] };
  const stopSnapshot = input.stopSnapshot ?? captureRoomStopSnapshot(roomId);
  if (isRoomGenerationStale(roomId, stopSnapshot.roomGeneration)) return { commandIds: [] };
  const controller = new AbortController();
  const unregister = registerRoomController(roomId, controller);
  const commandIds: string[] = [];
  const priorSteps: Array<{ name: string; text: string }> = [];

  try {
    for (let index = 0; index < members.length; index += 1) {
      const member = members[index]!;
      const nextMember = members[index + 1];
      const stepContext = priorSteps.length
        ? `\n\n已完成的前置步骤：\n${priorSteps.map((step, i) => `${i + 1}. ${step.name}：\n${step.text.slice(0, 2000)}`).join("\n\n")}`
        : "";
      const directive = [
        `你正在执行群聊有序协作接力（第 ${index + 1}/${members.length} 步）。`,
        input.promptHint ? `本轮协作要点：${input.promptHint}` : "",
        nextMember ? `完成后请把可供下一位成员（${getRoomMemberName(nextMember)}）直接衔接的关键结论写清楚。` : "你是最后一步，请整合前面步骤给出清晰最终答复。",
        "直接用 piora_room send_shared（replyTo 设为本条 Message ID）向群聊回复，不要手动 @其他人（系统会自动推进下一步）。",
      ].filter(Boolean).join("\n");

      const outcome = await runSingleTurnAndWait(roomId, member, {
        messageId: input.messageId,
        content: `${input.content}${stepContext}`,
        replyTo: findRoomMessage(roomId, input.messageId)?.replyTo,
        correlationId: `room-relay:${input.messageId}:${index + 1}`,
        turnDirective: directive,
        attempt: index + 1,
        router: input.router,
        signal: controller.signal,
        stopSnapshot,
      });
      if (outcome.commandId) commandIds.push(outcome.commandId);
      if (outcome.status !== "completed" || controller.signal.aborted || isRoomGenerationStale(roomId, stopSnapshot.roomGeneration)) {
        break;
      }
      if (outcome.replyText) priorSteps.push({ name: outcome.name, text: outcome.replyText });
    }
    return { commandIds };
  } finally {
    unregister();
  }
}

/**
 * `/debate <topic>`:
 * Round 1: 2-3 members present distinct stances in parallel.
 * Round 2: Cross-rebuttal seeing Round 1 arguments.
 * Round 3: Synthesizer / moderator delivers structured conclusion.
 */
export async function runRoomDebate(
  roomId: string,
  input: {
    messageId: string;
    topic: string;
    explicitMemberIds: string[];
    router?: SessionMessageRouter;
    stopSnapshot?: RoomStopSnapshot;
  },
): Promise<{ commandIds: string[] }> {
  const room = getRoom(roomId);
  const participants = chooseDiscussionParticipants(room, input.explicitMemberIds, 3);
  if (participants.length === 0) return { commandIds: [] };
  const stopSnapshot = input.stopSnapshot ?? captureRoomStopSnapshot(roomId);
  if (isRoomGenerationStale(roomId, stopSnapshot.roomGeneration)) return { commandIds: [] };
  const controller = new AbortController();
  const unregister = registerRoomController(roomId, controller);
  const commandIds: string[] = [];

  const debaters = participants.length >= 3 ? participants.slice(0, 2) : participants;
  const moderator = participants.length >= 3
    ? participants[2]!
    : room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId) ?? participants[0]!;

  appendRoomMessage(roomId, {
    authorKind: "system",
    authorId: "piora",
    authorName: "Piora",
    replyTo: input.messageId,
    correlationId: `room-debate:${input.messageId}:start`,
    content: `开始对抗辩论：${debaters.map(getRoomMemberName).join(" vs ")}（主持总结：${getRoomMemberName(moderator)}）`,
  });

  try {
    // Round 1: Opening stances in parallel
    const stances = debaters.length === 1
      ? ["请从正反两面拆解该议题的核心论点与风险。"]
      : ["你作为【正方/支持与收益视角】，重点论证可行方案、核心优势与最佳落地路径。", "你作为【反方/质疑与风险视角】，重点挑战假设、揭示隐患、边界条件与替代方案。"];

    const round1 = await Promise.all(debaters.map((member, index) => runSingleTurnAndWait(roomId, member, {
      messageId: input.messageId,
      content: `辩论议题：${input.topic}`,
      correlationId: `room-debate:${input.messageId}:r1:${member.memberId}`,
      turnDirective: [
        `【辩论第 1 轮 · 立论】${stances[index] ?? stances[0]}`,
        "结合你的成员设定发表鲜明、言之有据的观点（控制在精炼要点内）。",
        "使用 piora_room send_shared（replyTo 设为本条 Message ID）发言，不要 @其他人。",
      ].join("\n"),
      attempt: 1,
      router: input.router,
      signal: controller.signal,
      stopSnapshot,
    })));
    round1.forEach((item) => { if (item.commandId) commandIds.push(item.commandId); });
    if (controller.signal.aborted || isRoomGenerationStale(roomId, stopSnapshot.roomGeneration)) return { commandIds };

    // Round 2: Cross-rebuttal (only when >= 2 debaters completed Round 1)
    const completedR1 = round1.filter((item) => item.status === "completed" && item.replyText);
    let completedR2: StageDispatchOutcome[] = [];
    if (debaters.length >= 2 && completedR1.length >= 2) {
      const r1Transcript = completedR1.map((item) => `【${item.name} 第1轮立论】\n${item.replyText!.slice(0, 1800)}`).join("\n\n");
      const round2 = await Promise.all(debaters.map((member) => runSingleTurnAndWait(roomId, member, {
        messageId: input.messageId,
        content: `辩论议题：${input.topic}\n\n各方第 1 轮立论：\n${r1Transcript}`,
        correlationId: `room-debate:${input.messageId}:r2:${member.memberId}`,
        turnDirective: [
          "【辩论第 2 轮 · 交锋回应】针对对方第 1 轮最关键的论点进行直接回应、补充或反驳，指出共识与尚未解决的核心分歧。",
          "保持克制、高信息密度，使用 piora_room send_shared（replyTo 设为本条 Message ID）发言，不要 @其他人。",
        ].join("\n"),
        attempt: 2,
        router: input.router,
        signal: controller.signal,
        stopSnapshot,
      })));
      round2.forEach((item) => { if (item.commandId) commandIds.push(item.commandId); });
      completedR2 = round2.filter((item) => item.status === "completed" && item.replyText);
    }
    if (controller.signal.aborted || isRoomGenerationStale(roomId, stopSnapshot.roomGeneration)) return { commandIds };

    // Round 3: Moderator synthesis
    const summaryInput = [
      `辩论议题：${input.topic}`,
      completedR1.length ? `第 1 轮立论：\n${completedR1.map((item) => `- ${item.name}：${item.replyText!.slice(0, 1400)}`).join("\n")}` : "",
      completedR2.length ? `第 2 轮交锋：\n${completedR2.map((item) => `- ${item.name}：${item.replyText!.slice(0, 1400)}`).join("\n")}` : "",
    ].filter(Boolean).join("\n\n");
    const verdict = await runSingleTurnAndWait(roomId, moderator, {
      messageId: input.messageId,
      content: summaryInput,
      correlationId: `room-debate:${input.messageId}:synthesis`,
      turnDirective: [
        "【辩论终局总结】请综合上述交锋，输出结构化结论：",
        "1. 已达成的共识",
        "2. 核心分歧与权衡条件",
        "3. 建议采纳的行动方案",
        "使用 piora_room send_shared（replyTo 设为本条 Message ID）发表最终总结，不要 @其他人。",
      ].join("\n"),
      attempt: 3,
      router: input.router,
      signal: controller.signal,
      stopSnapshot,
    });
    if (verdict.commandId) commandIds.push(verdict.commandId);
    return { commandIds };
  } finally {
    unregister();
  }
}

/**
 * `/council <topic>`:
 * Stage 1: Independent parallel opinions from participants (up to 6).
 * Stage 2: Coordinator synthesizes consensus, disagreements, and recommended answer.
 */
export async function runRoomCouncil(
  roomId: string,
  input: {
    messageId: string;
    topic: string;
    explicitMemberIds: string[];
    router?: SessionMessageRouter;
    stopSnapshot?: RoomStopSnapshot;
  },
): Promise<{ commandIds: string[] }> {
  const room = getRoom(roomId);
  const participants = chooseDiscussionParticipants(room, input.explicitMemberIds, 6);
  if (participants.length === 0) return { commandIds: [] };
  const stopSnapshot = input.stopSnapshot ?? captureRoomStopSnapshot(roomId);
  if (isRoomGenerationStale(roomId, stopSnapshot.roomGeneration)) return { commandIds: [] };
  const controller = new AbortController();
  const unregister = registerRoomController(roomId, controller);
  const commandIds: string[] = [];

  const synthesizer = room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId)
    ?? participants[0]!;

  appendRoomMessage(roomId, {
    authorKind: "system",
    authorId: "piora",
    authorName: "Piora",
    replyTo: input.messageId,
    correlationId: `room-council:${input.messageId}:start`,
    content: `开始圆桌评议：${participants.map(getRoomMemberName).join("、")} 独立作答后由 ${getRoomMemberName(synthesizer)} 综合汇总`,
  });

  try {
    const stage1 = await Promise.all(participants.map((member) => runSingleTurnAndWait(roomId, member, {
      messageId: input.messageId,
      content: `圆桌议题：${input.topic}`,
      correlationId: `room-council:${input.messageId}:s1:${member.memberId}`,
      turnDirective: [
        "【圆桌评议 · 独立意见】请完全从你的专长与视角独立回答上述议题，给出明确判断、关键依据和潜在盲点。",
        "使用 piora_room send_shared（replyTo 设为本条 Message ID）发言，不要 @其他人。",
      ].join("\n"),
      attempt: 1,
      router: input.router,
      signal: controller.signal,
      stopSnapshot,
    })));
    stage1.forEach((item) => { if (item.commandId) commandIds.push(item.commandId); });
    if (controller.signal.aborted || isRoomGenerationStale(roomId, stopSnapshot.roomGeneration)) return { commandIds };

    const completed = stage1.filter((item) => item.status === "completed" && item.replyText);
    if (participants.length >= 2 && completed.length > 0) {
      const councilOpinions = completed.map((item) => `【${item.name}】\n${item.replyText!.slice(0, 1600)}`).join("\n\n");
      const synth = await runSingleTurnAndWait(roomId, synthesizer, {
        messageId: input.messageId,
        content: `圆桌议题：${input.topic}\n\n各成员独立意见：\n${councilOpinions}`,
        correlationId: `room-council:${input.messageId}:synthesis`,
        turnDirective: [
          "【圆桌综合裁决】请整合所有成员的独立意见，提炼一份高质量综合答复：",
          "- 共识要点",
          "- 观点差异与各自适用前提",
          "- 综合推荐结论与下一步建议",
          "使用 piora_room send_shared（replyTo 设为本条 Message ID）发表最终总结，不要 @其他人。",
        ].join("\n"),
        attempt: 2,
        router: input.router,
        signal: controller.signal,
        stopSnapshot,
      });
      if (synth.commandId) commandIds.push(synth.commandId);
    }
    return { commandIds };
  } finally {
    unregister();
  }
}

/**
 * `/summary [focus]`:
 * Dispatches a focused recap over up to 60 recent shared messages.
 */
export async function runRoomSummary(
  roomId: string,
  input: {
    messageId: string;
    focus: string;
    explicitMemberIds: string[];
    router?: SessionMessageRouter;
    stopSnapshot?: RoomStopSnapshot;
  },
): Promise<{ commandIds: string[] }> {
  const room = getRoom(roomId);
  const target = (input.explicitMemberIds.length > 0 ? resolveOrderedMembers(room, input.explicitMemberIds)[0] : undefined)
    ?? room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId)
    ?? room.members[0];
  if (!target) return { commandIds: [] };
  const dispatched = await dispatchRoomChat(roomId, {
    messageId: input.messageId,
    content: input.focus ? `请围绕「${input.focus}」总结当前群聊记录。` : "请总结当前群聊的核心进展与结论。",
    targetSessionIds: [target.binding.sessionId],
    correlationId: `room-summary:${input.messageId}`,
    autoRound: 0,
    maxAutoRounds: 0,
    fullWindowLimit: 60,
    suppressAutoMentions: true,
    turnDirective: [
      "【群聊阶段总结】请基于以上共享对话历史，输出结构化纪要：",
      "1. 核心结论与共识",
      "2. 已确定的决策/约束",
      "3. 关键分歧、风险或未决待办",
      "使用 piora_room send_shared（replyTo 设为本条 Message ID）回复，不要 @其他人。",
    ].join("\n"),
    router: input.router,
    stopSnapshot: input.stopSnapshot,
  });
  return { commandIds: dispatched.dispatched.map((item) => item.commandId) };
}
