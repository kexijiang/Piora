import { createHash, randomUUID } from "node:crypto";
import { findRoomMessage, getRoom } from "./room-store";
import { isCurrentRoomQuestion } from "./room-question";
import { getSessionMessageRouter, type SessionMessageRouter } from "./session-message-router";
import type { SessionCommandEvent } from "./session-message-types";
import {
  deleteTeamExecutionSecret,
  persistTeamExecutionContext,
  resolveTeamExecutionContext,
} from "./team-execution-secrets";
import { TeamError } from "./team-errors";
import { activeDispatch, chooseTaskMember } from "./team/assignment";
import { isCurrentDispatch } from "./team/reducer-dispatch";
import { budgetDispatchSlots, budgetWaitEvent, isBudgetExceeded } from "./team/budget";
import { dispatchPrompt, nextDispatchAttempt, planningDispatchPrompt } from "./team/dispatch";
import { integrationTaskId, planIntegration } from "./team/integration";
import { deliverRunMilestone, publishVisibleMilestones } from "./team/milestones";
import { taskReachedRetryLimit } from "./team/plan-revision";
import { canReplanInPhase } from "./team/reducer-replan";
import { advancePendingReplan, detectReplanTrigger, recoverUnqueuedReplan, replanOrFallback, requestReplan } from "./team/replan-coordinator";
import { applyRunDecision, type TeamRunDecision } from "./team/run-decisions";
import { deriveReadyTaskIds, isTerminalTeamRun } from "./team-run-reducer";
import { liveTeamTaskHeartbeat } from "./team-prompt-context";
import { getTeamRunStore, type CreateTeamRunInput, type TeamRunStore } from "./team-run-store";
import {
  TEAM_DEFAULTS,
  type AppendTeamEventInput,
  type CollaborationRoomV3,
  type PersistedTeamExecutionRef,
  type RoomMemberV3,
  type TeamDispatchState,
  type TeamExecutionContext,
  type TeamRunState,
  type TeamTask,
} from "./team-types";

export type ReconcileReason =
  | "created" | "plan_submitted" | "task_changed" | "review_changed"
  | "command_event" | "lease_timeout" | "user_resumed" | "startup" | "manual";

interface CoordinatorOptions {
  store?: TeamRunStore;
  router?: Pick<SessionMessageRouter, "dispatchSessionMessage" | "cancelCommand" | "subscribeEvents">
    & Partial<Pick<SessionMessageRouter, "listEvents">>;
  now?: () => number;
  uuid?: () => string;
}

declare global {
  var __pioraTeamCoordinator: TeamCoordinatorService | undefined;
  var __pioraTeamReconcileLocks: Map<string, Promise<void>> | undefined;
}

function reconcileLocks(): Map<string, Promise<void>> {
  return globalThis.__pioraTeamReconcileLocks ??= new Map();
}

function runKey(roomId: string, runId: string): string {
  return `${roomId}:${runId}`;
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function planningMember(room: CollaborationRoomV3): RoomMemberV3 | undefined {
  const id = room.coordination.plannerMemberId ?? room.coordination.coordinatorMemberId;
  return room.members.find(member => member.memberId === id);
}

function planningBindingIssue(member: RoomMemberV3 | undefined): string | undefined {
  if (!member) return "未找到负责规划的智能体。请在群聊设置中指定规划者，再重试运行。";
  if (member.binding.status === "ready") return undefined;
  const agent = "规划智能体「" + member.profile.name + "」";
  return member.binding.status === "needs_restart" && member.binding.managedByPiora
    ? agent + "需要重启。请在群聊设置的智能体列表点击「应用配置」，再重试运行。"
    : agent + "的会话绑定不可用。请在群聊设置检查成员状态或重新绑定会话，再重试运行。";
}

function planningDispatchFailure(room: CollaborationRoomV3, dispatch: TeamDispatchState, code?: string, message?: string): string | undefined {
  if (dispatch.purpose !== "planning") return undefined;
  const planner = planningMember(room);
  return planningBindingIssue(planner)
    ?? (code === "TEAM_INVALID_CONTEXT" && (planner?.binding.sessionId !== dispatch.sessionId || /binding no longer matches/i.test(message ?? ""))
      ? "规划智能体的会话绑定已变更。请在群聊设置检查该成员的配置后重试运行。"
      : undefined);
}

export class TeamCoordinatorService {
  /** @internal */
  readonly store: TeamRunStore;
  private readonly router: CoordinatorOptions["router"];
  /** @internal */
  readonly now: () => number;
  private readonly uuid: () => string;
  private readonly subscriptions = new Map<string, () => void>();

  constructor(options: CoordinatorOptions = {}) {
    this.store = options.store ?? getTeamRunStore();
    this.router = options.router ?? getSessionMessageRouter();
    this.now = options.now ?? Date.now;
    this.uuid = options.uuid ?? randomUUID;
  }

  async createRun(input: CreateTeamRunInput): Promise<TeamRunState> {
    return this.serialize(input.roomId, "__create__", async () => {
      const room = getRoom(input.roomId);
      if (room.coordination.mode !== "team") throw new TeamError("TEAM_INVALID_INPUT", "当前协作空间尚未启用团队编排模式。");
      await this.store.migrateLegacyRoomTasks(room.id, room.coordination.coordinatorMemberId);
      if (input.correlationId) {
        const existing = this.store.findTeamRunByCorrelationId(room.id, input.correlationId);
        if (existing) return existing;
      }
      const active = this.store.listTeamRuns(room.id, { includeTerminal: false, limit: 10 });
      if (TEAM_DEFAULTS.oneActiveRunPerRoom && active.length > 0) {
        throw new TeamError("TEAM_REVISION_CONFLICT", "当前协作空间已有运行中的团队任务。", { teamRunId: active[0]!.id });
      }
      const state = await this.store.createTeamRun({
        ...input, coordinatorMemberId: room.coordination.coordinatorMemberId, budgetLimits: room.coordination.budget,
      });
      return this.reconcile(state.roomId, state.id, "created");
    });
  }

  private async serialize<T>(roomId: string, teamRunId: string, operation: () => Promise<T>): Promise<T> {
    const key = runKey(roomId, teamRunId);
    const previous = reconcileLocks().get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const chain = previous.then(() => current);
    reconcileLocks().set(key, chain);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (reconcileLocks().get(key) === chain) reconcileLocks().delete(key);
    }
  }

  /** @internal */
  createDispatch(
    state: TeamRunState,
    member: RoomMemberV3,
    taskId: string,
    purpose: TeamExecutionContext["purpose"],
    attempt: number,
  ): { dispatch: TeamDispatchState; context: TeamExecutionContext } {
    const now = this.now();
    const leaseToken = this.uuid();
    const dispatchId = this.uuid();
    const dispatch: TeamDispatchState = {
      dispatchId,
      purpose,
      taskId,
      memberId: member.memberId,
      sessionId: member.binding.sessionId,
      attempt,
      retryGeneration: state.retryGeneration ?? 0,
      leaseTokenHash: hashToken(leaseToken),
      status: "requested",
      requestedAt: now,
      updatedAt: now,
    };
    const context: TeamExecutionContext = {
      schemaVersion: 1,
      roomId: state.roomId,
      teamRunId: state.id,
      taskId,
      dispatchId,
      memberId: member.memberId,
      profileRevision: member.profile.revision,
      attempt,
      leaseToken,
      purpose,
    };
    return { dispatch, context };
  }

  /** @internal */
  async queueDispatch(state: TeamRunState, context: TeamExecutionContext, prompt: string): Promise<void> {
    const ref = persistTeamExecutionContext(context);
    const retryGeneration = state.activeDispatches[context.dispatchId]?.retryGeneration ?? 0;
    await this.store.appendTeamOutbox(state.roomId, state.id, {
      kind: "dispatch",
      idempotencyKey: `team:${state.roomId}:${state.id}:${context.taskId}:${context.purpose}:${retryGeneration}:${context.attempt}`,
      payload: { targetSessionId: context.memberId, sessionId: this.dispatchSession(state, context.dispatchId), prompt, teamExecutionRef: ref },
    });
  }

  private dispatchSession(state: TeamRunState, dispatchId: string): string {
    const dispatch = state.activeDispatches[dispatchId];
    if (!dispatch) throw new TeamError("TEAM_INVALID_CONTEXT", "Dispatch was not persisted before its outbox item.");
    return dispatch.sessionId;
  }

  private async requestPlanning(state: TeamRunState, room: CollaborationRoomV3): Promise<TeamRunState> {
    if (state.phase === "interrupted" || isBudgetExceeded(state, this.now())) return state;
    const member = planningMember(room);
    const issue = planningBindingIssue(member);
    if (issue || !member) {
      return this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{
        type: "run.interrupted", reason: issue ?? "未找到负责规划的智能体。",
      }]);
    }
    const attempt = nextDispatchAttempt(state, "planning", "__planning__", member.memberId);
    if (attempt > TEAM_DEFAULTS.maxTaskAttempts) {
      return this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{
        type: "run.interrupted", reason: "系统连续多次未能生成有效计划。这不是你缺少信息；可点击“重试运行”让系统重新规划。",
      }]);
    }
    const { dispatch, context } = this.createDispatch(state, member, "__planning__", "planning", attempt);
    const next = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{ type: "planning.requested", dispatch }]);
    await this.queueDispatch(next, context, planningDispatchPrompt(room.coordination.planApproval));
    await this.deliverPendingOutbox(next.roomId, next.id);
    const current = this.store.getTeamRun(next.roomId, next.id);
    return activeDispatch(current.activeDispatches[dispatch.dispatchId]!) ? current : this.requestPlanning(current, getRoom(room.id));
  }

  private async dispatchTask(state: TeamRunState, room: CollaborationRoomV3, task: TeamTask): Promise<TeamRunState> {
    const member = chooseTaskMember(room, state, task);
    if (!member) return state;
    const { dispatch, context } = this.createDispatch(state, member, task.id, "task", task.attempt + 1);
    const next = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{
      type: "task.dispatch_requested", taskId: task.id, dispatch, leaseTokenHash: dispatch.leaseTokenHash,
    }]);
    await this.queueDispatch(next, context, dispatchPrompt("task", task));
    return next;
  }

  private async requestReview(state: TeamRunState, room: CollaborationRoomV3, task: TeamTask): Promise<TeamRunState> {
    const slots = budgetDispatchSlots(state, this.now());
    if (slots === 0) return state;
    const configured = task.reviewPolicy.reviewerMemberIds.length > 0
      ? task.reviewPolicy.reviewerMemberIds
      : room.coordination.defaultReviewerMemberIds;
    const decisions = Object.values(state.reviewDecisions)
      .filter((decision) => decision.taskId === task.id && decision.round === task.reviewRound);
    const decidedMembers = new Set(decisions.map((decision) => decision.reviewerMemberId));
    const activeMembers = new Set(Object.values(state.activeDispatches)
      .filter((dispatch) => dispatch.purpose === "review" && dispatch.taskId === task.id && isCurrentDispatch(state, dispatch))
      .map((dispatch) => dispatch.memberId));
    const approvalsNeeded = Math.max(0, task.reviewPolicy.minimumApprovals
      - new Set(decisions.filter((decision) => decision.verdict === "approved").map((decision) => decision.reviewerMemberId)).size);
    const eligibleReviewers = (memberIds: string[]) => memberIds
      .map((id) => room.members.find((member) => member.memberId === id))
      .filter((member): member is RoomMemberV3 => Boolean(member
        && member.binding.status === "ready"
        && member.memberId !== task.assignedMemberId
        && !decidedMembers.has(member.memberId)
        && !activeMembers.has(member.memberId)))
      .filter((member) => nextDispatchAttempt(state, "review", task.id, member.memberId) <= TEAM_DEFAULTS.maxTaskAttempts);
    const configuredReviewers = eligibleReviewers(configured);
    // Review is an automatic quality gate, not a request for human approval.
    // A small team must remain usable, so fall back to any ready member when
    // the preferred independent reviewers are unavailable.
    const fallbackReviewers = eligibleReviewers(room.members.map((member) => member.memberId))
      .filter((member) => !configuredReviewers.some((configuredMember) => configuredMember.memberId === member.memberId));
    const reviewers = [...configuredReviewers, ...fallbackReviewers].slice(0, Math.max(1, approvalsNeeded));
    if (approvalsNeeded === 0) return state;
    if (reviewers.length < approvalsNeeded) {
      return this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{
        type: "run.interrupted",
        reason: `任务“${task.title}”暂时没有可运行的智能体完成自动质量检查。请确认成员在线后重试；无需人工审批。`,
      }]);
    }
    const work = reviewers.slice(0, slots).map((reviewer) => this.createDispatch(
      state, reviewer, task.id, "review", nextDispatchAttempt(state, "review", task.id, reviewer.memberId),
    ));
    let next = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{
      type: "task.review_requested", taskId: task.id, dispatches: work.map((item) => item.dispatch),
    }]);
    for (const item of work) await this.queueDispatch(next, item.context, dispatchPrompt("review", task));
    next = this.store.getTeamRun(state.roomId, state.id);
    return next;
  }

  private async requestSynthesis(state: TeamRunState, room: CollaborationRoomV3): Promise<TeamRunState> {
    if (isBudgetExceeded(state, this.now())) return state;
    const member = room.members.find((candidate) => candidate.memberId === state.coordinatorMemberId);
    if (!member) throw new TeamError("TEAM_MEMBER_NOT_FOUND", "未找到协调智能体。");
    const attempt = nextDispatchAttempt(state, "synthesis", "__synthesis__", member.memberId);
    if (attempt > TEAM_DEFAULTS.maxTaskAttempts) {
      return this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{
        type: "run.interrupted", reason: "系统连续多次未能生成最终汇总。这不是你缺少信息；可点击“重试运行”再次汇总。",
      }]);
    }
    const { dispatch, context } = this.createDispatch(state, member, "__synthesis__", "synthesis", attempt);
    const next = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{ type: "run.synthesis_requested", dispatch }]);
    await this.queueDispatch(next, context, dispatchPrompt("synthesis"));
    await this.deliverPendingOutbox(next.roomId, next.id);
    const current = this.store.getTeamRun(next.roomId, next.id);
    return activeDispatch(current.activeDispatches[dispatch.dispatchId]!) ? current : this.requestSynthesis(current, room);
  }

  /** @internal */
  async deliverPendingOutbox(roomId: string, teamRunId: string): Promise<void> {
    for (const record of this.store.listTeamOutbox(roomId, teamRunId, { pendingOnly: true })) {
      if (record.kind === "room_message") {
        await deliverRunMilestone(this.store, record);
        continue;
      }
      if (record.kind !== "dispatch") continue;
      const ref = record.payload.teamExecutionRef as PersistedTeamExecutionRef | undefined;
      const sessionId = record.payload.sessionId;
      const prompt = record.payload.prompt;
      if (!ref || typeof sessionId !== "string" || typeof prompt !== "string") {
        await this.store.markTeamOutboxFailed(roomId, teamRunId, record.id, "TEAM_INVALID_CONTEXT");
        continue;
      }
      try {
        const pending = this.store.getTeamRun(roomId, teamRunId);
        const requested = pending.activeDispatches[ref.dispatchId];
        if (!requested || !isCurrentDispatch(pending, requested)) {
          await this.store.markTeamOutboxFailed(roomId, teamRunId, record.id, "TEAM_INVALID_CONTEXT");
          deleteTeamExecutionSecret(ref);
          continue;
        }
        const context = resolveTeamExecutionContext(ref);
        this.ensureSessionSubscription(sessionId);
        const receipt = await this.router!.dispatchSessionMessage({
          targetSessionId: sessionId,
          content: prompt,
          source: "room",
          roomContext: { roomId, messageId: context.dispatchId },
          idempotencyKey: record.idempotencyKey,
          teamExecution: context,
          expiresAt: this.now() + TEAM_DEFAULTS.dispatchQueueTimeoutMs,
        });
        let state = this.store.getTeamRun(roomId, teamRunId);
        const dispatch = state.activeDispatches[context.dispatchId];
        if (dispatch && isCurrentDispatch(state, dispatch) && !dispatch.commandId) {
          state = await this.store.appendTeamRunEvents(roomId, teamRunId, state.revision, [{
            type: "task.dispatch_accepted", taskId: context.taskId, dispatchId: context.dispatchId, commandId: receipt.commandId,
          }]);
        }
        await this.store.markTeamOutboxDelivered(roomId, teamRunId, record.id);
        deleteTeamExecutionSecret(ref);
        // Replay a fast command's events that arrived before its receipt was saved.
        for (const event of this.router!.listEvents?.(sessionId) ?? []) {
          if (event.commandId === receipt.commandId) this.observeSessionEvent(event);
        }
      } catch (error) {
        await this.store.markTeamOutboxFailed(roomId, teamRunId, record.id, (error as { code?: string }).code ?? "DISPATCH_FAILED");
        const state = this.store.getTeamRun(roomId, teamRunId);
        const dispatchId = ref.dispatchId;
        const dispatch = state.activeDispatches[dispatchId];
        if (dispatch && isCurrentDispatch(state, dispatch)) {
          const code = (error as { code?: string }).code;
          const reason = error instanceof Error ? error.message : "任务分派失败。";
          const bindingIssue = planningDispatchFailure(getRoom(roomId), dispatch, code, reason);
          await this.store.appendTeamRunEvents(roomId, teamRunId, state.revision, [{
            type: "dispatch.failed", dispatchId, taskId: ref.taskId, code, reason: bindingIssue ?? reason,
          }, ...(bindingIssue ? [{ type: "run.interrupted", reason: bindingIssue } as const] : [])]);
        }
      }
    }
  }

  private ensureSessionSubscription(sessionId: string): void {
    if (this.subscriptions.has(sessionId)) return;
    const unsubscribe = this.router!.subscribeEvents(sessionId, (event) => this.observeSessionEvent(event));
    this.subscriptions.set(sessionId, unsubscribe);
  }

  private isDispatchEvent(event: SessionCommandEvent): boolean {
    return ["prompt_started", "command_completed", "command_failed", "command_interrupted", "command_cancelled", "command_expired", "prompt_error"].includes(event.type);
  }

  private observeSessionEvent(event: SessionCommandEvent): void {
    if (!event.commandId || !this.isDispatchEvent(event)) return;
    void this.onSessionCommandEvent(event).catch(error => console.warn("[rooms] Team command event could not be applied.", error));
  }

  private async recoverExpiredTasks(state: TeamRunState, now: number, leaseDurationMs: number): Promise<TeamRunState> {
    for (const task of Object.values(state.tasks)) {
      if (task.status !== "running" || !task.lease?.expiresAt || task.lease.expiresAt > now) continue;
      const heartbeat = liveTeamTaskHeartbeat(state, task, now, leaseDurationMs);
      if (heartbeat) {
        state = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [heartbeat]);
        continue;
      }
      state = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [
        { type: "task.interrupted", taskId: task.id, dispatchId: task.lease.dispatchId, reason: "任务执行租约已过期。" },
        ...(task.attempt < task.maxAttempts ? [{ type: "task.requeued", taskId: task.id, reason: "Retry after lease expiry." } as const] : []),
      ]);
    }
    return state;
  }

  private async markReadyTasks(state: TeamRunState): Promise<TeamRunState> {
    for (const taskId of deriveReadyTaskIds(state)) {
      state = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{ type: "task.ready", taskId }]);
    }
    return state;
  }

  private async reconcilePromptPhase(state: TeamRunState, room: CollaborationRoomV3): Promise<TeamRunState | undefined> {
    if (state.phase === "waiting_user") {
      await this.deliverPendingOutbox(state.roomId, state.id);
      return this.store.getTeamRun(state.roomId, state.id);
    }
    if (isBudgetExceeded(state, this.now())) return undefined;
    if (state.phase === "draft") return this.requestPlanning(state, room);
    if (state.phase === "planning") {
      await this.deliverPendingOutbox(state.roomId, state.id);
      const refreshed = this.store.getTeamRun(state.roomId, state.id);
      const hasPlanningDispatch = Object.values(refreshed.activeDispatches)
        .some((dispatch) => dispatch.purpose === "planning" && activeDispatch(dispatch));
      return !refreshed.plan && !hasPlanningDispatch ? this.requestPlanning(refreshed, room) : refreshed;
    }
    if (state.phase === "synthesizing") {
      await this.deliverPendingOutbox(state.roomId, state.id);
      const refreshed = this.store.getTeamRun(state.roomId, state.id);
      const hasSynthesisDispatch = Object.values(refreshed.activeDispatches)
        .some((dispatch) => dispatch.purpose === "synthesis" && activeDispatch(dispatch));
      return hasSynthesisDispatch ? refreshed : this.requestSynthesis(refreshed, room);
    }
    return undefined;
  }

  private async advanceTaskReviews(state: TeamRunState, room: CollaborationRoomV3): Promise<TeamRunState> {
    for (const task of Object.values(state.tasks)) {
      if (task.status === "submitted") {
        state = task.reviewPolicy.required
          ? await this.requestReview(state, room, task)
          : await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{ type: "task.completed", taskId: task.id }]);
        continue;
      }
      if (task.status !== "reviewing") continue;
      const decisions = Object.values(state.reviewDecisions)
        .filter((decision) => decision.taskId === task.id && decision.round === task.reviewRound);
      const changes = decisions.find((decision) => decision.verdict === "changes_requested");
      if (changes) {
        state = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [
          { type: "task.changes_requested", taskId: task.id, reason: changes.summary },
        ]);
        if (taskReachedRetryLimit(state.tasks[task.id]!)) {
          state = await replanOrFallback(this, state, room, { kind: "review_limit", taskId: task.id });
          if (!canReplanInPhase(state)) return state;
        } else {
          state = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [
            { type: "task.requeued", taskId: task.id, reason: "Reviewer requested changes." },
          ]);
        }
        continue;
      }
      const approvals = new Set(decisions.filter((decision) => decision.verdict === "approved").map((decision) => decision.reviewerMemberId)).size;
      if (approvals >= task.reviewPolicy.minimumApprovals) {
        state = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{ type: "task.completed", taskId: task.id }]);
        continue;
      }
      const reviewActive = Object.values(state.activeDispatches)
        .some((dispatch) => dispatch.purpose === "review" && dispatch.taskId === task.id && isCurrentDispatch(state, dispatch));
      if (!reviewActive) state = await this.requestReview(state, room, task);
    }
    return state;
  }

  private async dispatchReadyTasks(state: TeamRunState, room: CollaborationRoomV3): Promise<TeamRunState> {
    const activeCount = Object.values(state.activeDispatches).filter(dispatch => isCurrentDispatch(state, dispatch)).length;
    let capacity = Math.max(0, room.coordination.maxConcurrency - activeCount);
    const readyTasks = Object.values(state.tasks)
      .filter((task) => task.status === "ready")
      .sort((left, right) => right.priority - left.priority);
    for (const task of readyTasks) {
      if (capacity <= 0 || isBudgetExceeded(state, this.now())) break;
      const next = await this.dispatchTask(state, room, task);
      if (next.revision === state.revision) continue;
      state = next;
      capacity -= 1;
    }
    return state;
  }

  private async advanceReadyWork(state: TeamRunState, room: CollaborationRoomV3): Promise<TeamRunState> {
    if (!canReplanInPhase(state)) return state;
    state = await this.advanceTaskReviews(state, room);
    if (!canReplanInPhase(state) || isBudgetExceeded(state, this.now())) return state;
    state = await advancePendingReplan(this, state, room);
    if (!canReplanInPhase(state) || state.replan?.active || isBudgetExceeded(state, this.now())) return state;
    state = await this.markReadyTasks(state);

    const activeTaskStatuses = ["dispatching", "queued", "running", "submitted", "reviewing"];
    const stranded = Object.values(state.tasks).filter((task) => task.status === "ready" && !chooseTaskMember(room, state, task));
    const hasActiveWork = Object.values(state.tasks).some(task => activeTaskStatuses.includes(task.status))
      || Object.values(state.activeDispatches).some(dispatch => isCurrentDispatch(state, dispatch));
    if (stranded.length > 0 && !hasActiveWork) {
      return this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [{
        type: "run.interrupted",
        reason: `没有可分派的智能体能执行“${stranded.map((task) => task.title).join("、")}”。进度已保存，请检查群聊设置中的成员状态及任务指定的执行者，再重试。`,
      }]);
    }
    return this.dispatchReadyTasks(state, room);
  }

  private async pauseExceededRun(state: TeamRunState, room: CollaborationRoomV3): Promise<TeamRunState> {
    const event = budgetWaitEvent(state, this.now());
    if (!event) return state;
    const waiting = await this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [event]);
    publishVisibleMilestones(waiting, room);
    return waiting;
  }

  private async resolveStalledOrFinishedRun(state: TeamRunState, room: CollaborationRoomV3): Promise<TeamRunState | undefined> {
    if (state.replan?.active) return undefined;
    const tasks = Object.values(state.tasks);
    const activeDispatches = Object.values(state.activeDispatches);
    if (tasks.length > 0
      && tasks.every((task) => task.status === "completed" || task.status === "skipped")
      && !activeDispatches.some(dispatch => isCurrentDispatch(state, dispatch))) {
      const integration = planIntegration(state, room, this.now());
      if (integration) return this.store.appendTeamRunEvents(state.roomId, state.id, state.revision, [integration]);
      return this.requestSynthesis(state, room);
    }
    const trigger = detectReplanTrigger(state);
    if (trigger && trigger.kind !== "user_guidance") return replanOrFallback(this, state, room, trigger);
    return undefined;
  }

  private async reconcileUnlocked(roomId: string, teamRunId: string, reason: ReconcileReason): Promise<TeamRunState> {
    let state = this.store.getTeamRun(roomId, teamRunId);
    if (state.stopRequested) return state;
    const room = getRoom(roomId);
    publishVisibleMilestones(state, room);
    if (isTerminalTeamRun(state) || state.phase === "interrupted") return state;
    const budgetExceeded = isBudgetExceeded(state, this.now());
    if (reason === "startup") state = await recoverUnqueuedReplan(this, state);

    state = await this.recoverExpiredTasks(state, this.now(), room.coordination.leaseDurationMs);
    if (!budgetExceeded) state = await this.markReadyTasks(state);
    const promptPhaseResult = await this.reconcilePromptPhase(state, room);
    if (promptPhaseResult) return this.pauseExceededRun(promptPhaseResult, room);

    publishVisibleMilestones(state, room);
    state = await this.advanceReadyWork(state, room);
    if (state.phase === "interrupted" || isTerminalTeamRun(state)) return state;
    publishVisibleMilestones(state, room);
    const revisionBeforeDelivery = state.revision;
    await this.deliverPendingOutbox(roomId, teamRunId);
    state = this.store.getTeamRun(roomId, teamRunId);
    if (state.revision !== revisionBeforeDelivery && !isTerminalTeamRun(state)) {
      return this.reconcileUnlocked(roomId, teamRunId, "manual");
    }

    if (isBudgetExceeded(state, this.now())) return this.pauseExceededRun(state, room);
    if (!canReplanInPhase(state)) return state;
    const next = await this.resolveStalledOrFinishedRun(state, room) ?? state;
    const integrationId = integrationTaskId(teamRunId);
    if (!state.tasks[integrationId] && next.tasks[integrationId]?.status === "pending") {
      return this.reconcileUnlocked(roomId, teamRunId, "manual");
    }
    return this.pauseExceededRun(next, room);
  }

  reconcile(roomId: string, teamRunId: string, reason: ReconcileReason): Promise<TeamRunState> {
    return this.serialize(roomId, teamRunId, () => this.reconcileUnlocked(roomId, teamRunId, reason));
  }

  async decideRun(roomId: string, teamRunId: string, decision: TeamRunDecision): Promise<TeamRunState> {
    return this.serialize(roomId, teamRunId, async () => {
      const state = this.store.getTeamRun(roomId, teamRunId);
      const stopped = await applyRunDecision(this.store, state, decision, () => this.cancelRunUnlocked(roomId, teamRunId, "用户停止达到预算上限的团队任务。"));
      if (stopped) return stopped;
      return this.reconcileUnlocked(roomId, teamRunId, decision.decision === "revise" ? "plan_submitted" : "user_resumed");
    });
  }

  async onUserGuidance(roomId: string, teamRunId: string, messageId: string, memberIds?: string[]): Promise<TeamRunState> {
    return this.serialize(roomId, teamRunId, async () => {
      let state = this.store.getTeamRun(roomId, teamRunId);
      if (!state.guidance?.some((item) => item.messageId === messageId)) {
        state = await this.store.appendTeamRunEvents(roomId, teamRunId, state.revision, [
          { type: "run.guidance_added", messageId, ...(memberIds?.length ? { memberIds } : {}) },
        ]);
      }
      if (!canReplanInPhase(state) || this.store.listTeamRunEvents(roomId, teamRunId).some(({ event }) => (
        (event.type === "replan.requested" || event.type === "replan.trigger_deferred")
        && event.trigger.kind === "user_guidance" && event.trigger.messageId === messageId
      ))) return state;
      const room = getRoom(roomId);
      const next = await requestReplan(this, state, room, { kind: "user_guidance", messageId }) ?? this.store.getTeamRun(roomId, teamRunId);
      return this.pauseExceededRun(next, room);
    });
  }

  async resumeRun(roomId: string, teamRunId: string, guidance?: string, questionId?: string, answerMessageId?: string): Promise<TeamRunState> {
    return this.serialize(roomId, "__create__", () => this.serialize(roomId, teamRunId, async () => {
      const other = this.store.listTeamRuns(roomId, { includeTerminal: false, limit: 500 }).find((run) => run.id !== teamRunId && !isTerminalTeamRun(run));
      if (other) throw new TeamError("TEAM_REVISION_CONFLICT", "请先完成或停止当前任务，再恢复历史任务。");
      const state = this.store.getTeamRun(roomId, teamRunId);
      if (!state.plan && state.phase === "interrupted") {
        const issue = planningBindingIssue(planningMember(getRoom(roomId)));
        if (issue) throw new TeamError("TEAM_REVISION_CONFLICT", issue);
      }
      const correlationId = answerMessageId ? `room-answer:${answerMessageId}` : undefined;
      if (correlationId && this.store.listTeamRunEvents(roomId, teamRunId).some((entry) => entry.event.type === "run.resumed" && entry.correlationId === correlationId)) {
        return this.reconcileUnlocked(roomId, teamRunId, "user_resumed");
      }
      if (questionId && !isCurrentRoomQuestion(findRoomMessage(roomId, questionId), state)) throw new TeamError("TEAM_REVISION_CONFLICT", "问题已处理，请查看最新任务状态。");
      const events: AppendTeamEventInput[] = [];
      if (answerMessageId && !state.guidance?.some((item) => item.messageId === answerMessageId)) {
        events.push({ event: { type: "run.guidance_added", messageId: answerMessageId } });
      }
      events.push({ event: { type: "run.resumed", guidance, answerMessageId }, ...(correlationId ? { correlationId } : {}) });
      await this.store.appendTeamRunEvents(roomId, teamRunId, state.revision, events);
      return this.reconcileUnlocked(roomId, teamRunId, "user_resumed");
    }));
  }

  async cancelRun(roomId: string, teamRunId: string, reason: string): Promise<TeamRunState> {
    return this.serialize(roomId, teamRunId, () => this.cancelRunUnlocked(roomId, teamRunId, reason));
  }

  private async cancelRunUnlocked(roomId: string, teamRunId: string, reason: string): Promise<TeamRunState> {
    let state = this.store.getTeamRun(roomId, teamRunId);
    if (isTerminalTeamRun(state)) return state;
    if (!state.stopRequested) state = await this.store.appendTeamRunEvents(roomId, teamRunId, state.revision, [{ type: "run.stop_requested", reason }]);
    const stopped = await Promise.allSettled(state.stopRequested!.commandIds.map((id) => this.router!.cancelCommand(id)));
    if (stopped.some((result) => result.status === "rejected")) throw new TeamError("TEAM_INTERNAL_ERROR", "部分成员尚未确认停止，请重试停止。任务队列暂不推进。");
    state = this.store.getTeamRun(roomId, teamRunId);
    return this.store.appendTeamRunEvents(roomId, teamRunId, state.revision, [{ type: "run.cancelled", reason: state.stopRequested!.reason }]);
  }

  async recoverAll(): Promise<void> {
    for (const roomId of this.store.listRoomIds()) {
      try {
        const room = getRoom(roomId);
        await this.store.migrateLegacyRoomTasks(roomId, room.coordination.coordinatorMemberId);
      } catch { /* Corrupt/partial Rooms remain isolated from process startup. */ }
    }
    for (const state of await this.store.recoverUnfinishedTeamRuns()) {
      if (state.stopRequested) {
        try { await this.cancelRun(state.roomId, state.id, state.stopRequested.reason); }
        catch (error) { console.error("[rooms] stop recovery requires retry", error); }
        continue;
      }
      for (const dispatch of Object.values(state.activeDispatches)) if (isCurrentDispatch(state, dispatch)) this.ensureSessionSubscription(dispatch.sessionId);
      await this.reconcile(state.roomId, state.id, "startup");
    }
    for (const roomId of this.store.listRoomIds()) {
      for (const state of this.store.listTeamRuns(roomId, { limit: 500 })) {
        if (state.phase === "completed") await this.deliverPendingOutbox(roomId, state.id);
      }
      try { await (await import("./room-submissions")).drainRoomSubmissions(roomId); } catch { /* Retry on the next reconnect; other rooms remain recoverable. */ }
    }
  }

  async onSessionCommandEvent(event: SessionCommandEvent): Promise<void> {
    if (!event.commandId || !this.isDispatchEvent(event)) return;
    for (const roomId of this.store.listRoomIds()) {
      for (const state of this.store.listTeamRuns(roomId, { limit: 500, includeTerminal: false })) {
        const matched = Object.values(state.activeDispatches).find((candidate) => candidate.commandId === event.commandId);
        if (!matched) continue;
        await this.serialize(state.roomId, state.id, async () => {
          let current = this.store.getTeamRun(state.roomId, state.id);
          const dispatch = current.activeDispatches[matched.dispatchId];
          if (current.stopRequested || !dispatch || !isCurrentDispatch(current, dispatch) || isTerminalTeamRun(current)) return;
          if (event.type === "prompt_started" && event.runId && dispatch.status !== "running") {
            current = await this.store.appendTeamRunEvents(current.roomId, current.id, current.revision, [{
              type: "task.prompt_started", taskId: dispatch.taskId, dispatchId: dispatch.dispatchId, promptRunId: event.runId,
              ...(dispatch.purpose === "task" ? { leaseDurationMs: getRoom(current.roomId).coordination.leaseDurationMs } : {}),
            }]);
          } else if (["command_failed", "command_interrupted", "command_cancelled", "command_expired", "prompt_error"].includes(event.type)) {
            const bindingIssue = planningDispatchFailure(getRoom(current.roomId), dispatch, event.errorCode, event.errorMessage);
            current = await this.store.appendTeamRunEvents(current.roomId, current.id, current.revision, [{
              type: "dispatch.failed", dispatchId: dispatch.dispatchId, taskId: dispatch.taskId, code: event.errorCode,
              reason: bindingIssue ?? event.errorMessage ?? event.errorCode ?? "会话命令执行失败。",
            }, ...(bindingIssue ? [{ type: "run.interrupted", reason: bindingIssue } as const] : [])]);
          } else if (event.type === "command_completed") {
            const task = current.tasks[dispatch.taskId];
            if (dispatch.purpose === "task" && task?.status === "running") {
              current = await this.store.appendTeamRunEvents(current.roomId, current.id, current.revision, [
                { type: "task.interrupted", taskId: task.id, dispatchId: dispatch.dispatchId, reason: "智能体回复结束，但没有提交结构化任务结果。" },
                ...(task.attempt < task.maxAttempts ? [{ type: "task.requeued", taskId: task.id, reason: "Retry after missing structured submission." } as const] : []),
              ]);
            } else {
              current = await this.store.appendTeamRunEvents(current.roomId, current.id, current.revision, [{
                type: "dispatch.failed", dispatchId: dispatch.dispatchId, taskId: dispatch.taskId,
                code: "TEAM_STRUCTURED_SUBMISSION_REQUIRED",
                reason: `智能体回复结束，但没有提交所需的结构化“${dispatch.purpose}”结果。`,
              }]);
            }
          }
          await this.reconcileUnlocked(current.roomId, current.id, "command_event");
        });
        return;
      }
    }
  }

  destroy(): void {
    for (const unsubscribe of this.subscriptions.values()) unsubscribe();
    this.subscriptions.clear();
  }
}

export function getTeamCoordinatorService(): TeamCoordinatorService {
  const current = globalThis.__pioraTeamCoordinator;
  // globalThis preserves active subscriptions across Next.js hot reloads. An
  // instance from the previous module evaluation otherwise keeps invoking its
  // old prototype methods, so refresh the prototype without destroying active
  // commands or requiring a manually maintained version counter.
  if (current) {
    if (!(current instanceof TeamCoordinatorService)) Object.setPrototypeOf(current, TeamCoordinatorService.prototype);
    return current;
  }
  return globalThis.__pioraTeamCoordinator = new TeamCoordinatorService();
}

export function resetTeamCoordinatorForTests(): void {
  globalThis.__pioraTeamCoordinator?.destroy();
  globalThis.__pioraTeamCoordinator = undefined;
  globalThis.__pioraTeamReconcileLocks?.clear();
}
