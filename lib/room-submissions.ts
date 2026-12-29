import { createHash, randomUUID } from "node:crypto";
import { ensureRoomSessionIsolation } from "./room-session-isolation";
import { localRoomUserAuthor } from "./room-local-user";
import { learnInRoom } from "./identities/memory";
import { roomMessageAttribution, ROOM_SENDER_AUTHORITY_NOTE } from "./room-sender";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import lockfile from "proper-lockfile";
import { appendRoomMessage, emitRoomPresence, findRoomMessage, getRoom, readRoomMessageFullContent } from "./room-store";
import { isRoomBroadcast, resolveRoomMentions } from "./room-chat-routing";
import { TeamError } from "./team-errors";
import { ATTACHMENT_LIMITS } from "./prompt-input-policy";
import { isCurrentRoomQuestion } from "./room-question";
import { publishRoomMemberSelection, selectRoomMessageHandler, type RoomSelectionServices } from "./room-member-selection";
import type { CollaborationRoom, RoomAttachment, RoomMention, RoomMessage, RoomRouteDecision, RoomSubmission } from "./room-types";
import type { SessionMessageImage } from "./session-message-types";
import { shouldStartTeamTask, type TeamTaskClassifier } from "./team/intake";
import { TEAM_DEFAULTS } from "./team-types";
import { captureRoomStopSnapshot, isRoomGenerationStale, registerRoomController, type RoomStopSnapshot } from "./rooms/active-control";
import { stopRoomActivity } from "./rooms/abort";
import { runRoomCouncil, runRoomDebate, runRoomRelay, runRoomSummary } from "./rooms/discussion-orchestrator";
import { routeRoomMessage, type RoomFastRouterServices } from "./rooms/fast-router";
import { prepareRoomImages, storePreparedRoomImages } from "./rooms/images";
import { addRoomMemoryFact } from "./rooms/memory";
import { maybeScheduleRoomMemoryCompaction } from "./rooms/memory-compactor";
import { toggleRoomReaction } from "./rooms/reactions";
import { parseRoomSlashCommand } from "./rooms/slash-commands";
import { emitRoomEvent } from "./rooms/storage";

export interface RoomSubmissionInput {
  sessionId: string;
  clientPromptId: string;
  content: string;
  intent?: RoomSubmission["intent"];
  mentions?: RoomMention[];
  replyTo?: string;
  replyMode?: "inline" | "thread";
  attachments?: RoomAttachment[];
  images?: SessionMessageImage[];
}

export type RoomSubmissionServices = Partial<RoomSelectionServices> & RoomFastRouterServices & {
  classifyTeamTask?: TeamTaskClassifier;
};

type SavedSubmissionInput = Omit<RoomSubmissionInput, "images">;
type SavedSubmission = RoomSubmission & {
  input: SavedSubmissionInput;
  requestHash: string;
  actorMemberId?: string;
  autoTeamTask?: true;
};

declare global {
  var __pioraRoomSubmissionFlights: Map<string, Promise<SavedSubmission>> | undefined;
}
const terminal = new Set(["completed", "cancelled", "failed"]);

function directory(roomId: string): string {
  const path = join(getRoom(roomId).paths.shared, "submissions");
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

function recordPath(roomId: string, id: string): string {
  return join(directory(roomId), `${createHash("sha256").update(id).digest("hex")}.json`);
}

function readRecord(roomId: string, id: string): SavedSubmission | undefined {
  const path = recordPath(roomId, id);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as SavedSubmission : undefined;
}

function publicSubmission(record: SavedSubmission): RoomSubmission {
  const { input: _input, requestHash: _hash, autoTeamTask: _task, ...receipt } = record;
  void _input; void _hash; void _task;
  return receipt;
}

function writeRecord(record: SavedSubmission): void {
  record.updatedAt = Math.max(Date.now(), record.updatedAt + 1);
  const path = recordPath(record.roomId, record.clientPromptId);
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(record), { encoding: "utf8", mode: 0o600, flush: true });
  renameSync(temporary, path);
  try {
    emitRoomEvent({ type: "submission", roomId: record.roomId, submission: publicSubmission(record) });
  } catch {
    // Event broadcast is best-effort; disk receipt is authoritative.
  }
}

export function listRoomSubmissions(roomId: string): RoomSubmission[] {
  return readdirSync(directory(roomId)).filter((name) => name.endsWith(".json")).flatMap((name) => {
    try {
      const { input: _input, requestHash: _hash, autoTeamTask: _task, ...record } = JSON.parse(readFileSync(join(directory(roomId), name), "utf8")) as SavedSubmission;
      void _input; void _hash; void _task;
      return record.roomId === roomId ? [record] : [];
    } catch { return []; }
  }).sort((a, b) => a.createdAt - b.createdAt);
}

async function withRoomDeliveryLock<T>(roomId: string, action: () => Promise<T>): Promise<T> {
  const release = await lockfile.lock(directory(roomId), { realpath: false, stale: 120_000, retries: { retries: 100, minTimeout: 20, maxTimeout: 100 } });
  try { return await action(); } finally { await release(); }
}

async function withReceiptLock<T>(roomId: string, id: string, action: () => T | Promise<T>): Promise<T> {
  const release = await lockfile.lock(recordPath(roomId, id), { realpath: false, stale: 120_000, update: 15_000,
    retries: { retries: 1200, minTimeout: 50, maxTimeout: 250 } });
  try { return await action(); } finally { await release(); }
}

async function activeRun(roomId: string) {
  const { getTeamRunStore } = await import("./team-run-store");
  return getTeamRunStore().listTeamRuns(roomId, { includeTerminal: false, limit: 50 }).find((run) => !terminal.has(run.phase));
}

function confirmSubmission(record: SavedSubmission): SavedSubmission {
  record.status = "delivered";
  delete record.error;
  writeRecord(record);
  return record;
}

async function recoverAppliedAnswer(record: SavedSubmission, parentRunId?: string): Promise<boolean> {
  if (record.intent !== "answer" || !parentRunId) return false;
  const { getTeamRunStore } = await import("./team-run-store");
  const events = getTeamRunStore().listTeamRunEvents(record.roomId, parentRunId);
  if (!events.some((entry) => entry.event.type === "run.resumed" && entry.correlationId === `room-answer:${record.messageId}`)) return false;
  record.teamRunId = parentRunId;
  confirmSubmission(record);
  return true;
}

function submissionObjective(content: string, message: RoomMessage): string {
  const extras: string[] = [];
  if (message.attachments?.length) {
    extras.push(`用户附件（按需使用文件工具读取）：\n${message.attachments.map((file) => JSON.stringify(file)).join("\n")}`);
  }
  if (message.images?.length) {
    extras.push(`用户附带了 ${message.images.length} 张图片。`);
  }
  return extras.length ? `${content}\n\n${extras.join("\n\n")}` : content;
}

type PostDeliveryJob = () => Promise<{ commandIds: string[] }>;

async function deliver(record: SavedSubmission, stopSnapshot: RoomStopSnapshot): Promise<{ record: SavedSubmission; postJob?: PostDeliveryJob }> {
  if (record.intent === "share") return { record: confirmSubmission(record) };
  const room = getRoom(record.roomId);
  const message = findRoomMessage(room.id, record.messageId)!;
  const parent = message.replyTo ? findRoomMessage(room.id, message.replyTo) : undefined;
  const parentRunId = parent?.teamRunId ?? /^team:([^:]+):question:/u.exec(parent?.correlationId ?? "")?.[1];
  // A run event may be durable even when the final submission receipt was not.
  if (await recoverAppliedAnswer(record, parentRunId)) return { record };
  const fullText = readRoomMessageFullContent(room.id, message);
  const contentForAgent = submissionObjective(fullText, message);
  const current = await activeRun(room.id);
  const { getSessionMessageRouter } = await import("./session-message-router");
  const router = getSessionMessageRouter();
  const { getTeamCoordinatorService } = await import("./team-coordinator-service");
  const service = getTeamCoordinatorService();
  const coordinator = room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId)!;
  const correlationId = `room:${message.id}`;

  // Handle explicit group slash commands (/stop, /remember, /debate, /council, /summary).
  const slash = record.intent === "auto" && !message.replyTo ? parseRoomSlashCommand(fullText) : null;
  if (record.intent === "auto" && slash?.command !== "stop" && isRoomGenerationStale(room.id, stopSnapshot.roomGeneration)) {
    throw new Error("群聊处理已停止，原消息已保留。");
  }
  if (slash) {
    if (slash.command === "stop") {
      await stopRoomActivity(room.id, { router });
      return { record: confirmSubmission(record) };
    }
    if (slash.command === "remember") {
      if (!slash.args) throw new TeamError("TEAM_INVALID_INPUT", "请在 /remember 后填写要记入群聊黑板的内容。");
      addRoomMemoryFact(room.id, {
        kind: "fact",
        content: slash.args,
        authorName: message.author.name,
        sourceMessageId: message.id,
      });
      try {
        toggleRoomReaction(room.id, {
          messageId: message.id,
          emoji: "✅",
          mode: "add",
          actor: { actorKind: "system", actorId: "piora", actorName: "Piora" },
        });
      } catch { /* Non-fatal ambient reaction. */ }
      record.routeDecision = { mode: "silent", memberIds: [], reason: "已记入群聊共享黑板" };
      return { record: confirmSubmission(record) };
    }
    if (slash.command === "summary") {
      record.routeDecision = {
        mode: "direct",
        memberIds: record.targetMemberIds.length ? [record.targetMemberIds[0]!] : [coordinator.memberId],
        reason: "群聊阶段总结",
        command: "summary",
      };
      const result = await runRoomSummary(room.id, {
        messageId: message.id,
        focus: slash.args,
        explicitMemberIds: record.targetMemberIds,
        router,
        stopSnapshot,
      });
      record.commandIds = [...new Set([...record.commandIds, ...result.commandIds])];
      return { record: confirmSubmission(record) };
    }
    if (slash.command === "debate" || slash.command === "council") {
      const topic = slash.args || "请围绕近期群聊议题展开讨论";
      const memberPool = record.targetMemberIds.length
        ? record.targetMemberIds
        : room.members.slice(0, slash.command === "debate" ? 3 : 6).map((member) => member.memberId);
      record.routeDecision = {
        mode: "parallel",
        memberIds: memberPool,
        reason: slash.command === "debate" ? "对抗辩论模式" : "圆桌评议模式",
        command: slash.command,
      };
      writeRecord(record);
      const discussion = slash.command === "debate" ? runRoomDebate : runRoomCouncil;
      return { record, postJob: () => discussion(room.id, { messageId: message.id, topic, explicitMemberIds: record.targetMemberIds, router, stopSnapshot }) };
    }
  }

  if (current && record.autoTeamTask) {
    // A crash can leave the Run durable while the submission is still accepted.
    const { getTeamRunStore } = await import("./team-run-store");
    const existing = current.sourceMessageId === message.id ? current : getTeamRunStore().findTeamRunByCorrelationId(room.id, correlationId);
    if (existing) {
      if (existing.phase === "draft") await service.reconcile(room.id, existing.id, "created");
      record.teamRunId = existing.id;
      return { record: confirmSubmission(record) };
    }
  }
  if (record.intent === "answer") {
    if (!parentRunId || !parent || !(parent.kind === "question" || parent.correlationId?.includes(":question:"))) {
      throw new TeamError("TEAM_INVALID_INPUT", "请选择要回答的具体问题。");
    }
    if (!current || current.id !== parentRunId || !isCurrentRoomQuestion(parent, current)) throw new TeamError("TEAM_REVISION_CONFLICT", "这个问题已处理，请查看最新任务状态。");
    record.teamRunId = current.id;
    await service.resumeRun(room.id, current.id, fullText, parent.id, message.id);
  } else if (record.intent === "new_task" || (record.autoTeamTask && !current && room.coordination.mode === "team")) {
    if (current) {
      record.status = "queued";
      writeRecord(record);
      return { record };
    }
    const run = await service.createRun({ roomId: room.id, objective: contentForAgent,
      coordinatorMemberId: coordinator.memberId, createdBy: { kind: "user", id: message.author.id },
      correlationId, sourceMessageId: message.id });
    record.teamRunId = run.id;
  } else if (current && !message.replyTo) {
    // A supplementary instruction is not an answer and cannot silently resume waiting_user.
    record.teamRunId = current.id;
    await service.onUserGuidance(room.id, current.id, message.id, record.targetMemberIds);
    const targets = Object.values(current.activeDispatches).filter((dispatch) => ["requested", "accepted", "queued", "running"].includes(dispatch.status)
      && (!record.targetMemberIds.length || record.targetMemberIds.includes(dispatch.memberId)));
    for (const sessionId of [...new Set(targets.map((dispatch) => dispatch.sessionId))]) {
      const { getActivePromptRun } = await import("./prompt-run-registry");
      const prompt = getActivePromptRun(sessionId);
      if (prompt?.roomContext?.roomId !== room.id || !targets.some((dispatch) => dispatch.sessionId === sessionId && (dispatch.promptRunId === prompt.runId || dispatch.dispatchId === prompt.roomContext?.messageId))) continue;
      const receipt = await router.dispatchSessionMessage({ targetSessionId: sessionId, content: `Sender: ${JSON.stringify(roomMessageAttribution(room, message, id => findRoomMessage(room.id, id)))}\n${ROOM_SENDER_AUTHORITY_NOTE}\n用户对当前任务的补充（保持原任务与审查约束）：\n${contentForAgent}`,
        source: "room", roomContext: { roomId: room.id, messageId: message.id }, delivery: "steer", idempotencyKey: `room:${message.id}:${sessionId}:supplement` });
      record.commandIds.push(receipt.commandId);
    }
    record.supplementedRun = true;
  } else {
    // Handle Fast Router silent acknowledgement cleanly without waking any member.
    if (!record.targetMemberIds.length && record.routeDecision?.mode === "silent") {
      try {
        toggleRoomReaction(room.id, {
          messageId: message.id,
          emoji: "👀",
          mode: "add",
          actor: {
            actorKind: "session",
            actorId: coordinator.binding.sessionId,
            actorName: coordinator.profile.name,
          },
        });
      } catch { /* Ambient reaction must never block silent confirmation. */ }
      return { record: confirmSubmission(record) };
    }
    // Handle Fast Router ordered multi-member relay outside the room delivery lock.
    if (!record.targetMemberIds.length && record.routeDecision?.mode === "relay" && record.routeDecision.memberIds.length > 1) {
      const relayIds = record.routeDecision.memberIds;
      if (relayIds.some((id) => !room.members.some((member) => member.memberId === id))) {
        throw new Error("选定成员已离开群聊，请重试原消息。");
      }
      const promptHint = record.routeDecision.promptHint;
      writeRecord(record);
      return { record, postJob: () => runRoomRelay(room.id, {
        messageId: message.id, content: contentForAgent, memberIds: relayIds, promptHint, router, stopSnapshot,
      }) };
    }

    let targetIds = record.targetMemberIds;
    if (!targetIds.length && parent?.author.kind === "session") {
      const owner = room.members.find((member) => member.binding.sessionId === parent.author.id || member.binding.previousSessionIds?.includes(parent.author.id));
      if (owner) targetIds = [owner.memberId];
    }
    const broadcast = isRoomBroadcast(message.content);
    if (broadcast) targetIds = room.members.map((member) => member.memberId);

    const routeDecision = !targetIds.length ? record.routeDecision : undefined;
    const routedIds = routeDecision?.memberIds.length
      ? routeDecision.memberIds
      : record.memberSelection?.selectedMemberId
        ? [record.memberSelection.selectedMemberId]
        : [coordinator.memberId];

    const requested = targetIds.length > 1 && room.coordination.mode === "team" && !broadcast
      ? [coordinator.memberId]
      : targetIds.length
        ? targetIds
        : routedIds;

    if (requested.some(id => !room.members.some(member => member.memberId === id))) throw new Error("选定成员已离开群聊，请重试原消息。");
    if (!targetIds.length && record.memberSelection?.selectedMemberId) publishRoomMemberSelection(room.id, message.id, record.memberSelection);

    const { dispatchRoomChat } = await import("./room-chat");
    const failedStatuses = new Set(["failed", "cancelled", "expired", "interrupted"]);
    const previousCommands = await Promise.all(record.commandIds.map((id) => router.getCommand(id)));
    const previouslyAccepted = new Set(previousCommands.flatMap((command) => !failedStatuses.has(command.status) ? [command.targetSessionId] : []));
    const remaining = requested.map((id) => room.members.find((member) => member.memberId === id)!.binding.sessionId).filter((id) => !previouslyAccepted.has(id));
    if (!remaining.length) return { record: confirmSubmission(record) };

    const isParallelRoute = routeDecision?.mode === "parallel" && requested.length > 1;
    const clarificationOnly = Boolean(record.memberSelection?.clarificationOnly || routeDecision?.mode === "clarify");
    const parallelDirective = isParallelRoute
      ? [
        `你与其他 ${requested.length - 1} 位群成员被同时邀请从各自专长发表观点。`,
        routeDecision?.promptHint ? `本轮协作要点：${routeDecision.promptHint}` : "",
        "请聚焦你最擅长的维度直接回答，避免泛泛重复，使用 piora_room send_shared（replyTo 设为本条 Message ID）回复，不要 @其他人。",
      ].filter(Boolean).join("\n")
      : routeDecision?.promptHint && room.coordination.mode === "manual"
        ? `Answer the message directly in the group using piora_room send_shared (with this roomId and replyTo set to Message ID above).\nRouting note: ${routeDecision.promptHint}`
        : undefined;

    const result = await dispatchRoomChat(room.id, {
      messageId: message.id,
      content: contentForAgent,
      authorName: "你",
      authorSessionId: record.input.sessionId,
      targetSessionIds: remaining,
      stopSnapshot,
      clarificationOnly,
      turnDirective: parallelDirective,
      suppressAutoMentions: broadcast || isParallelRoute,
      replyTo: message.replyTo,
      correlationId: message.id,
      attempt: record.commandIds.length + 1,
      intake: room.coordination.mode === "team" || Boolean(record.memberSelection) || Boolean(routeDecision),
      maxAutoRounds: broadcast || isParallelRoute ? 0 : 6,
      delivery: "next_turn",
    });
    record.commandIds = [...new Set([...record.commandIds, ...result.dispatched.map((item) => item.commandId)])];
    if (result.dispatched.some((item) => ["failed", "cancelled", "expired", "interrupted"].includes(item.status))) throw new Error("成员未能处理这条消息，原文已保留。");
    if (result.skipped.length) throw new Error(result.skipped.map((item) => item.reason).join("；"));
  }
  return { record: confirmSubmission(record) };
}

export async function startRoomIntakeTask(roomId: string, sessionId: string, messageId: string, objective: string) {
  return withRoomDeliveryLock(roomId, async () => {
    const room = getRoom(roomId);
    const message = findRoomMessage(roomId, messageId);
    if (!message?.clientPromptId || message.author.kind !== "user" || !room.members.some((member) => member.binding.sessionId === sessionId)) throw new TeamError("TEAM_INVALID_CONTEXT", "只能从当前群聊用户消息建立任务。");
    const record = readRecord(roomId, message.clientPromptId);
    if (record?.memberSelection?.selectedMemberId && !room.members.some(member => member.memberId === record.memberSelection!.selectedMemberId && member.binding.sessionId === sessionId)) throw new TeamError("TEAM_INVALID_CONTEXT", "只有本条消息选定的处理人可以建立任务。");
    if (record?.routeDecision?.memberIds.length && !room.members.some(member => record.routeDecision!.memberIds.includes(member.memberId) && member.binding.sessionId === sessionId)) throw new TeamError("TEAM_INVALID_CONTEXT", "只有本条消息选定的处理人可以建立任务。");
    if (record?.memberSelection?.clarificationOnly || record?.routeDecision?.mode === "clarify" || record?.routeDecision?.mode === "silent") throw new TeamError("TEAM_INVALID_CONTEXT", "成员均未认领时请先澄清需求，不能直接创建执行任务。");
    const { getTeamCoordinatorService } = await import("./team-coordinator-service");
    const run = await getTeamCoordinatorService().createRun({ roomId, objective, coordinatorMemberId: room.coordination.coordinatorMemberId,
      createdBy: { kind: "user", id: message.author.id }, correlationId: `room:${message.id}`, sourceMessageId: message.id });
    if (record) { record.teamRunId = run.id; writeRecord(record); }
    return run;
  });
}

async function runFastRouteForSubmission(
  room: CollaborationRoom,
  message: RoomMessage,
  classificationInput: string,
  teamTaskAllowed: boolean,
  services?: RoomSubmissionServices,
): Promise<RoomRouteDecision> {
  const coordinator = room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId) ?? room.members[0]!;
  const controller = new AbortController();
  const unregister = registerRoomController(room.id, controller);
  emitRoomPresence(room.id, {
    sessionId: coordinator.binding.sessionId,
    messageId: message.id,
    status: "processing",
    phase: "routing",
    detail: "正在智能分配回复成员",
  });
  try {
    const decision = services?.route
      ? await services.route(room, classificationInput, controller.signal)
      : await routeRoomMessage(room, classificationInput, {
        signal: controller.signal,
        excludeMessageId: message.id,
        timeoutMs: services?.timeoutMs,
        teamTaskAllowed,
      });
    controller.signal.throwIfAborted();
    emitRoomPresence(room.id, {
      sessionId: coordinator.binding.sessionId,
      messageId: message.id,
      status: "completed",
      detail: decision.reason,
    });
    return decision;
  } catch (error) {
    // Assignment happens before any member starts. A broken classification
    // response in an ordinary identity group need not strand the user's message.
    // Never retry a dispatched action or reinterpret a cancellation.
    if (room.coordination.mode === "manual" && coordinator?.identity && coordinator.binding.status === "ready"
      && !controller.signal.aborted && !(error instanceof Error && error.name === "AbortError")) {
      const reason = `未能自动选人，已交给${coordinator.profile.name}处理`;
      emitRoomPresence(room.id, {
        sessionId: coordinator.binding.sessionId, messageId: message.id, status: "completed", detail: reason,
      });
      return { mode: "direct", memberIds: [coordinator.memberId], reason };
    }
    emitRoomPresence(room.id, {
      sessionId: coordinator.binding.sessionId,
      messageId: message.id,
      status: "error",
      detail: "智能路由失败或已取消",
    });
    throw error;
  } finally {
    unregister();
  }
}

async function processSubmission(roomId: string, id: string, services?: RoomSubmissionServices): Promise<SavedSubmission> {
  const flights = globalThis.__pioraRoomSubmissionFlights ??= new Map();
  const key = recordPath(roomId, id);
  const existing = flights.get(key);
  if (existing) return existing;
  const stopSnapshot = captureRoomStopSnapshot(roomId);
  const flight = (async () => {
    let postJob: PostDeliveryJob | undefined;
    const settled = await withReceiptLock(roomId, id, async () => {
      const record = readRecord(roomId, id)!;
      if (record.status === "delivered") return record;
      if (record.status === "queued" && await activeRun(roomId)) return record;
      if (record.status === "error") { record.status = "accepted"; delete record.error; writeRecord(record); }
      try {
        const room = ensureRoomSessionIsolation(roomId);
        const message = findRoomMessage(roomId, record.messageId)!;
        const parent = message.replyTo ? findRoomMessage(roomId, message.replyTo) : undefined;
        const replyOwner = parent?.author.kind === "session" && room.members.some(member => member.binding.sessionId === parent.author.id || member.binding.previousSessionIds?.includes(parent.author.id));
        const fullContent = readRoomMessageFullContent(roomId, message);
        const slash = record.intent === "auto" && !message.replyTo ? parseRoomSlashCommand(fullContent) : null;
        if (!slash && record.intent === "auto" && !record.targetMemberIds.length && !replyOwner && !isRoomBroadcast(message.content)
          && (!await activeRun(roomId) || Boolean(message.replyTo))) {
          const extras: string[] = [];
          if (message.attachments?.length) extras.push(`附件：${message.attachments.map(file => file.name).join("、")}`);
          if (message.images?.length) extras.push(`图片：${message.images.length} 张`);
          const classificationInput = extras.length ? `${fullContent}\n${extras.join("\n")}` : fullContent;
          const coordinator = room.members.find((member) => member.memberId === room.coordination.coordinatorMemberId);
          const teamTaskAllowed = room.coordination.mode === "team" && !message.replyTo && Boolean(record.input.content.trim())
            && !record.memberSelection && !record.commandIds.length
            && Buffer.byteLength(submissionObjective(fullContent, message), "utf8") <= TEAM_DEFAULTS.maxInputBytes;
          if (teamTaskAllowed && coordinator && services?.classifyTeamTask && !record.routeDecision && !record.autoTeamTask
            && await shouldStartTeamTask(coordinator, classificationInput, services.classifyTeamTask)) {
            record.autoTeamTask = true;
          }
          if (!record.autoTeamTask || getRoom(roomId).coordination.mode !== "team") {
            const useLegacyAssess = Boolean(services?.assess && !services?.route) || Boolean(record.memberSelection);
            if (useLegacyAssess) {
              record.memberSelection ??= { assessments: [] };
              writeRecord(record);
              const selectionServices = services?.assess
                ? { assess: services.assess, timeoutMs: services.timeoutMs }
                : undefined;
              await selectRoomMessageHandler(roomId, message.id, classificationInput, record.memberSelection, () => writeRecord(record), selectionServices);
            } else if (!record.routeDecision) {
              if (isRoomGenerationStale(roomId, stopSnapshot.roomGeneration)) throw new Error("群聊处理已停止，原消息已保留。");
              const decision = await runFastRouteForSubmission(room, message, classificationInput, teamTaskAllowed, services);
              if (decision.mode === "team_task") {
                if (!teamTaskAllowed) throw new TeamError("TEAM_INVALID_CONTEXT", "此消息不能自动发起团队任务。");
                record.autoTeamTask = true;
              }
              record.routeDecision = decision;
              writeRecord(record);
            }
          }
          if (record.autoTeamTask) writeRecord(record);
        }
        return await withRoomDeliveryLock(roomId, async () => {
          const latest = readRecord(roomId, id)!;
          try {
            const outcome = await deliver(latest, stopSnapshot);
            postJob = outcome.postJob;
            return outcome.record;
          } catch (error) {
            latest.status = "error";
            latest.error = error instanceof Error ? error.message : String(error);
            writeRecord(latest);
            return latest;
          }
        });
      } catch (error) {
        record.status = "error";
        record.error = error instanceof Error ? error.message : String(error);
        writeRecord(record);
        return record;
      }
    });
    let result = settled;
    if (postJob) {
      let commandIds: string[] = [];
      let deliveryError: string | undefined;
      try {
        ({ commandIds } = await postJob());
        if (isRoomGenerationStale(roomId, stopSnapshot.roomGeneration)) deliveryError = "群聊处理已停止，原消息已保留。";
        else if (commandIds.length === 0) deliveryError = "没有成员接收这次讨论，原消息已保留。";
      } catch (error) {
        deliveryError = error instanceof Error ? error.message : String(error);
      }
      result = await withReceiptLock(roomId, id, () => {
        const latest = readRecord(roomId, id)!;
        latest.commandIds = [...new Set([...latest.commandIds, ...commandIds])];
        if (!deliveryError) return confirmSubmission(latest);
        latest.status = "error";
        latest.error = deliveryError;
        writeRecord(latest);
        return latest;
      });
    }
    if (!services && result.status === "delivered") {
      maybeScheduleRoomMemoryCompaction(roomId);
    }
    return result;
  })();
  flights.set(key, flight);
  try { return await flight; } finally { if (flights.get(key) === flight) flights.delete(key); }
}

export function canRetryRoomSubmissionBySession(roomId: string, clientPromptId: unknown, sessionId: unknown): boolean {
  if (typeof clientPromptId !== "string" || !/^[\w-]{8,160}$/u.test(clientPromptId) || typeof sessionId !== "string" || !sessionId) return false;
  let room: CollaborationRoom;
  try { room = getRoom(roomId); } catch { return false; }
  const known = readRecord(roomId, clientPromptId);
  if (!known?.actorMemberId || known.input.sessionId !== sessionId) return false;
  return room.members.some((member) => member.memberId === known.actorMemberId);
}

export async function submitRoomMessage(roomId: string, input: RoomSubmissionInput, services?: RoomSubmissionServices, background = false) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || (input.mentions !== undefined && (!Array.isArray(input.mentions) || input.mentions.some((item) => !item || typeof item.memberId !== "string")))
    || (input.attachments !== undefined && (!Array.isArray(input.attachments) || input.attachments.some((item) => !item)))
    || (input.images !== undefined && !Array.isArray(input.images))
    || (input.replyTo !== undefined && typeof input.replyTo !== "string")
    || (input.replyMode !== undefined && input.replyMode !== "inline" && input.replyMode !== "thread")) throw new TeamError("TEAM_INVALID_INPUT", "消息格式无效。");
  const room = getRoom(roomId);
  if (typeof input.content !== "string" || (!input.content.trim() && !input.attachments?.length && !input.images?.length)
    || typeof input.clientPromptId !== "string" || !/^[\w-]{8,160}$/u.test(input.clientPromptId)) throw new TeamError("TEAM_INVALID_INPUT", "消息内容与发送标识无效。");
  const known = readRecord(roomId, input.clientPromptId);
  const actor = room.members.find((member) => member.binding.sessionId === input.sessionId);
  const receiptActor = known?.actorMemberId ? room.members.find((member) => member.memberId === known.actorMemberId) : undefined;
  // Old execution ids can retry only their exact accepted receipt, while its
  // stable member remains. They cannot authorize a new message after migration.
  if ((!actor && !(receiptActor && known?.input.sessionId === input.sessionId))
    || (known?.actorMemberId && actor && actor.memberId !== known.actorMemberId)) throw new TeamError("TEAM_INVALID_CONTEXT", "你不在这个群聊中。");
  if (Buffer.byteLength(input.content, "utf8") > 256 * 1024) throw new TeamError("TEAM_INPUT_TOO_LARGE", "消息超过 256 KiB。");
  if (input.intent && !["auto", "new_task", "answer", "share"].includes(input.intent)) throw new TeamError("TEAM_INVALID_INPUT", "消息意图无效。");
  if (input.attachments?.length) {
    const { checkPromptAttachments, InvalidAttachmentError } = await import("./http/prompt-attachments");
    const { AttachmentLimitError } = await import("./file-attachments");
    try {
      await checkPromptAttachments(input.attachments);
    } catch (error) {
      if (error instanceof AttachmentLimitError) {
        const { count, uploadMiB, referenceGiB } = ATTACHMENT_LIMITS;
        throw new TeamError("TEAM_INPUT_TOO_LARGE", `每条消息最多添加 ${count} 个文件，上传和粘贴内容合计不超过 ${uploadMiB} MiB，路径引用每个不超过 ${referenceGiB} GiB。`);
      }
      if (error instanceof InvalidAttachmentError) throw new TeamError("TEAM_INVALID_INPUT", "附件不存在或不在允许的目录中。");
      throw error;
    }
  }
  const preparedImages = prepareRoomImages(input.images);
  const imageFingerprints = preparedImages.map(({ image: { mimeType, sha256 } }) => ({ mimeType, sha256 }));
  const requestHash = createHash("sha256").update(JSON.stringify({
    sessionId: known?.input.sessionId ?? input.sessionId,
    clientPromptId: input.clientPromptId,
    content: input.content,
    intent: input.intent ?? "auto",
    mentions: (input.mentions ?? []).map(({ memberId, start, end }) => ({ memberId, start, end })),
    replyTo: input.replyTo ?? null,
    ...(input.replyMode ? { replyMode: input.replyMode } : {}),
    attachments: (input.attachments ?? []).map(({ name, path, mimeType }) => ({ name, path, mimeType: mimeType ?? null })),
    ...(imageFingerprints.length ? { images: imageFingerprints } : {}),
  })).digest("hex");
  const { images: _discardImages, ...savedInput } = input;
  void _discardImages;
  const slashCommand = (input.intent ?? "auto") === "auto" && !input.replyTo ? parseRoomSlashCommand(input.content) : null;
  const prepare = (saved: SavedSubmission | undefined) => {
    if (saved && saved.requestHash !== requestHash) throw new TeamError("TEAM_REVISION_CONFLICT", "这个发送标识已用于另一条消息。");
    if (saved && saved.status !== "error") return { message: findRoomMessage(roomId, saved.messageId)!, submission: saved };
    const parent = input.replyTo ? findRoomMessage(roomId, input.replyTo) : undefined;
    if (input.replyTo && !parent) throw new TeamError("TEAM_INVALID_INPUT", "回复的消息不存在。");
    const targetMemberIds = resolveRoomMentions(room, input.content, input.mentions);
    const content = input.content || (preparedImages.length ? "请查看图片。" : "请查看附件。");
    const threadRootId = parent
      ? (input.replyMode === "inline" && !parent.threadRootId ? undefined : parent.threadRootId ?? parent.id)
      : undefined;
    const storedImages = saved ? [] : storePreparedRoomImages(roomId, preparedImages);
    const message = saved ? findRoomMessage(roomId, saved.messageId)! : appendRoomMessage(roomId, {
      ...localRoomUserAuthor(), content,
      clientPromptId: input.clientPromptId, correlationId: `room-prompt:${input.clientPromptId}`,
      replyTo: input.replyTo, threadRootId,
      targetMemberIds, attachments: input.attachments, images: storedImages.length ? storedImages : undefined,
      ...(slashCommand ? { autoRound: 0, maxAutoRounds: 0 } : {}),
    });
    const record: SavedSubmission = saved ?? { clientPromptId: input.clientPromptId, roomId, messageId: message.id, status: "accepted",
      intent: input.intent ?? "auto", targetMemberIds, commandIds: [], createdAt: message.createdAt, updatedAt: Date.now(), input: savedInput, requestHash, actorMemberId: actor!.memberId };
    record.status = "accepted"; delete record.error; writeRecord(record);
    const linked = room.members.find(m => m.identity)?.identity;
    if (!saved && linked && !slashCommand) learnInRoom(linked.id, room.id, input.content, message.id, message.createdAt);
    return { message, submission: record };
  };
  // Admission only needs this ID's receipt and the journal's own append lock.
  // A cold member or slow Run dispatch can keep the delivery lock busy.
  const prepared = known && known.status !== "error" ? prepare(known)
    : await withReceiptLock(roomId, input.clientPromptId, () => prepare(readRecord(roomId, input.clientPromptId)));
  if (prepared.submission.status === "delivered" || prepared.submission.status === "queued") return prepared;
  if (background) {
    void processSubmission(roomId, input.clientPromptId, services).catch(() => {});
    return prepared;
  }
  return { message: prepared.message, submission: await processSubmission(roomId, input.clientPromptId, services) };
}

/** Safe to call on reconnect or startup: durable messages and Router keys make replay idempotent. */
export async function drainRoomSubmissions(roomId: string): Promise<void> {
  for (const item of listRoomSubmissions(roomId)) {
    if (item.status !== "accepted" && item.status !== "queued") continue;
    if (item.status === "queued" && await activeRun(roomId)) break;
    if (item.routeDecision?.mode === "relay" || item.routeDecision?.command === "debate" || item.routeDecision?.command === "council") {
      void processSubmission(roomId, item.clientPromptId).catch(() => {});
      continue;
    }
    const record = await processSubmission(roomId, item.clientPromptId);
    if (record.status === "queued") break;
  }
}
