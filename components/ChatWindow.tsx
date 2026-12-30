"use client";
import { modelTimeoutDisplay } from "@/lib/model-timeout-display";
import type { ChatCommandQueueActions } from "./ChatCommandCard";
import { NestedToolCallsContext } from "./NestedToolCalls";
import { BrowserHandoffNotice } from "./BrowserHandoffNotice";
import { BrowserPreviewScope } from "./browser-preview/BrowserActivityCard";
import { latestReplySource } from "@/lib/reply-suggestions";
import { registerAbortHandler } from "@/hooks/useKeyboardShortcuts";
import type { HistoryChatControls } from "@/lib/history-navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AgentMessage, BashExecutionMessage, SessionInfo, SessionTreeNode, UserMessage } from "@/lib/types";
import { prepareHistoryMessageRetry } from "@/lib/session-index/restore-user-content";
import type { Base64ImageAttachment } from "@/lib/image-attachments";
import { messageFingerprint } from "@/lib/chat-history";
import { CompactProcessContext } from "./CompactProcessContext";
import { ChatHistory, type ChatHistoryHandle } from "./ChatHistory";
import { ReplyInteractionContext, useReplyInteraction } from "./intelligent-ui/ReplyInteractionContext";
import { usePagedChatHistory } from "@/hooks/session/usePagedChatHistory";
import { MessageView } from "./MessageView";
import { RenderErrorBoundary } from "./RenderErrorBoundary";
import { ChatInput, type ChatInputHandle } from "./ChatInput";
import { ChatWorkflowDock } from "./workflow/ChatWorkflowDock";
import type { PausedGoalPendingSubmission } from "./workflow/useComposerWorkflow";
import { SubagentSessionBar } from "./subagents/SubagentSessionBar";
import { BackgroundTasksPill, openBackgroundTasksDrawer } from "./background-tasks/BackgroundTasksPill";
import { useWorkflow } from "@/hooks/useWorkflow";
import { useLaboratorySettings } from "@/hooks/useLaboratorySettings";
import { DEFAULT_WORKFLOW_TURN_BUDGET } from "@/lib/workflow-types";
import { ChatCommandCard, ChatCommandQueue, type ChatCommandCardActions } from "./ChatCommandCard";
import { NewSessionContextChip, NewSessionLauncher } from "./NewSessionLauncher";
import { SystemPromptSelector } from "./SystemPromptSelector";
import type { NewSessionInitialPrompt } from "./new-session-types";
import { persistentChatInputOptions } from "@/lib/chat-command-input";
import { ChatMinimap } from "./ChatMinimap";
import { ChatScrollRail } from "./ChatScrollRail";
import { DirectWelcome } from "./identities/ConversationIdentity";
import { useI18n } from "@/hooks/useI18n";
import { useAgentSession, type AgentPhase, type NoticeItem, type SlashCommandInfo } from "@/hooks/useAgentSession";
import { TaskDuration } from "./TaskDuration";
import { TurnFlow } from "./workflow/TurnFlow";
import { InterruptionNotice } from "./message-view/InterruptionNotice";
import { hasTurnToolProgress, shouldShowTailInterruptionBanner } from "@/lib/prompt-interruption";
import type { ModelSettingsFocusTarget } from "@/lib/model-image-error";
import { responseTaskTimings } from "@/lib/response-task-timing";
import { ToolReviewStatus } from "./ToolReviewStatus";
import { useDragDrop } from "@/hooks/useDragDrop";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useResizablePanel } from "@/hooks/useResizablePanel";
import { useChatColumnFill } from "@/hooks/useChatColumnFill";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { deriveCompanionActivityStatus, type CompanionActivity } from "@/lib/companion";
import { getCharacterSessionPhase } from "@/lib/character-director-state";
import { useCharacterDirectorState } from "@/hooks/useCharacterDirectorState";
import { formatStatusDuration } from "@/lib/status-duration";
import { AliIcon } from "./AliIcon";
import {
  CHAT_DISCLOSURE_SETTLE_EVENT,
  CHAT_TAIL_SPACER_CHANGE_EVENT,
  measureChatContentScrollHeight,
  shouldShowScrollToBottom,
} from "@/lib/chat-scroll";
import { getProjectLabel } from "@/lib/session-project-groups";
import { isProjectlessChatCwd } from "@/lib/projectless-chat-path";
import { ExtensionDialog, ExtensionCustomPanel } from "./ExtensionUi";
import { SideChatSelectionMenu } from "./side-chat/SideChatSelectionMenu";
import { PIORA_SIDE_CHAT_INSERT_MAIN_EVENT } from "./side-chat/side-chat-events";
import type { OpenSideChatRequest, OpenSideChatResult } from "./side-chat/useSideChatController";
import type { SessionCapabilitiesState } from "@/lib/session-capabilities";
import { findVisionAgentStatus, VisionAgentStatus } from "./VisionAgentStatus";
import type { CommandExecutionData } from "@/lib/command-execution";
import { CommandExecutionDialog } from "./CommandExecutionView";

interface Props {
  visible?: boolean;
  historyVisible?: boolean;
  onHistoryControlsChange?: (controls: HistoryChatControls | null) => void;
  session: SessionInfo | null;
  initialRunning?: boolean;
  focusEntryId?: string | null;
  newSessionCwd: string | null;
  newSessionInitialModel?: { provider: string; modelId: string } | null;
  initialPrompt?: NewSessionInitialPrompt | null;
  claimInitialPrompt?: (promptId: string) => boolean;
  onAgentEnd?: (sessionId: string) => void;
  onSessionCreated?: (session: SessionInfo) => void;
  onSessionForked?: (newSessionId: string) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => void;
  onSystemPromptChange?: (prompt: string | null) => void;
  onSessionStatsChange?: (stats: SessionStatsInfo | null) => void;
  onSessionStatsPanelOpen?: () => void;
  onContextUsageChange?: (usage: ContextUsage | null) => void;
  onOpenFile?: (filePath: string) => void;
  onCompanionActivityChange?: (activity: CompanionActivity) => void;
  characterWallpaperActivity?: boolean;
  onTaskControlsChange?: (controls: TaskControls | null) => void;
  onOpenTaskChanges?: () => void;
  onPromptStarted?: (sessionId: string, runId: string, timestamp: number) => void;
  runChangesSummary?: ReactNode;
  onRenameTask?: (name: string) => void | Promise<void>;
  onExportTask?: () => void;
  onSlashCommandsChange?: (commands: SlashCommandInfo[]) => void;
  onOpenAutomation?: (automationId: string) => void;
  onCapabilitiesChange?: (capabilities: SessionCapabilitiesState | null) => void;
  onOpenModels?: (target?: ModelSettingsFocusTarget) => void;
  onPromptSubmitted?: () => void;
  sideChatEnabled?: boolean;
  onOpenSideChat?: (request?: OpenSideChatRequest) => Promise<OpenSideChatResult> | OpenSideChatResult | void;
}

export interface TaskControls {
  disabled: boolean;
}

function phaseLabel(phase: AgentPhase, t: (key: string, params?: Record<string, string | number>) => string): string {
  if (phase?.kind === "stopping") return t("taskHeader.stopping");
  if (phase?.kind === "running_tools") {
    const names = (Array.isArray(phase.tools) ? phase.tools : []).map((t) => (typeof t?.name === "string" ? t.name : ""));
    if (names.length === 0) return t("chat.runningTool");
    if (names.every(name => name === "Agent")) return t("subagent.collaborationInProgress");
    if (names.length === 1) return t("chat.runningNamedTool", { name: names[0] });
    if (names.length <= 3) return t("chat.runningTools", { names: names.join(", ") });
    return t("chat.runningToolsMore", { names: names.slice(0, 2).join(", "), count: names.length - 2 });
  }
  if (phase?.kind === "waiting_model") return t("chat.waitingModel");
  if (phase?.kind === "running_command") return t("chat.runningCommand");
  return t("chat.thinking");
}

/** No output/tool/stream event for this long means the run is probably stuck. */
const STATUS_STALL_AFTER_MS = 45_000;

function StatusPulse({ label, elapsedMs, idleMs, retryInfo, t, compact = false }: {
  label: string;
  elapsedMs: number;
  idleMs: number;
  retryInfo: import("@/lib/rpc/rpm-limit").RetryInfo | null;
  t: (key: string, params?: Record<string, string | number>) => string;
  compact?: boolean;
}) {
  // The composer owns the rate-limit countdown, including in side chats.
  if (retryInfo?.retryAt) return null;
  const stalled = idleMs >= STATUS_STALL_AFTER_MS;
  return (
    <div className="py-2 text-text-muted" style={{ fontSize: compact ? "var(--text-sm)" : "var(--text-base)" }} role="status" aria-live="polite">
      <span className={stalled ? undefined : "animate-[pulse_1.5s_infinite]"}>{label}</span>
      {elapsedMs >= 1_000 ? (
        <span style={{ marginLeft: 8, opacity: 0.75 }}>{t("chat.statusElapsed", { duration: formatStatusDuration(elapsedMs) })}</span>
      ) : null}
      {stalled ? (
        <span style={{ marginLeft: 8, color: "var(--text)" }}>{t("chat.statusIdle", { duration: formatStatusDuration(idleMs) })}</span>
      ) : null}
      {retryInfo ? (
        <span style={{ marginLeft: 8, opacity: 0.75 }}>
          {t("chat.retrying", { attempt: retryInfo.attempt, max: retryInfo.maxAttempts })}
          {retryInfo.errorMessage ? ` — ${retryInfo.errorMessage}` : ""}
        </span>
      ) : null}
    </div>
  );
}

const CHAT_MINIMAP_WIDTH = 36;
const CHAT_COLUMN_PADDING = 16;
const CHAT_COLUMN_LEFT_PADDING = 36;
const CHAT_SCROLL_RAIL_WIDTH = 14;
const CHAT_SCROLL_RAIL_GAP = 10;
const CHAT_COLUMN_RIGHT_PADDING = CHAT_SCROLL_RAIL_WIDTH + CHAT_SCROLL_RAIL_GAP;
const CHAT_INPUT_RIGHT_PADDING = CHAT_MINIMAP_WIDTH + CHAT_COLUMN_RIGHT_PADDING;
const CHAT_COLUMN_DEFAULT_WIDTH = 780;
const CHAT_COLUMN_MIN_WIDTH = 560;
const CHAT_COLUMN_MAX_WIDTH = 1400;
const SCROLL_TO_BOTTOM_THRESHOLD = 96;

function getUserInputText(message: AgentMessage): string | null {
  if (message.role !== "user") return null;
  if (typeof message.content === "string") {
    const text = message.content.trim();
    return text.length > 0 ? text : null;
  }
  const text = Array.isArray(message.content)
    ? message.content
      .filter((block): block is { type: "text"; text: string } => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text)
      .join("\n")
      .trim()
    : "";
  return text.length > 0 ? text : null;
}

export function ChatWindow({ visible = true, historyVisible = false, onHistoryControlsChange, session, initialRunning, focusEntryId, newSessionCwd, newSessionInitialModel, initialPrompt, claimInitialPrompt, onAgentEnd, onSessionCreated, onSessionForked, modelsRefreshKey, chatInputRef, onBranchDataChange, onSystemPromptChange, onSessionStatsChange, onSessionStatsPanelOpen, onContextUsageChange, onOpenFile, onCompanionActivityChange, characterWallpaperActivity = false, onTaskControlsChange, onOpenTaskChanges, onPromptStarted, runChangesSummary, onSlashCommandsChange, onOpenAutomation, onCapabilitiesChange, onOpenModels, onPromptSubmitted, sideChatEnabled = false, onOpenSideChat }: Props) {
  // A new-chat action remounts this window. Directory names cannot identify
  // drafts: two new chats in the same project must never restore each other.
  const [newChatDraftKey] = useState(() => `new:${crypto.randomUUID()}`);
  const { t, locale } = useI18n();
  const laboratory = useLaboratorySettings();
  const compactProcess = true;
  const isMobile = useIsMobile();
  const chatSurfaceRef = useRef<HTMLDivElement>(null);
  const { fill: fillChatColumn } = useChatColumnFill();
  const chatColumnWidthRef = useRef(CHAT_COLUMN_DEFAULT_WIDTH);
  const getChatColumnMaxWidth = useCallback(() => {
    const surfaceWidth = chatSurfaceRef.current?.clientWidth
      ?? (typeof window === "undefined" ? CHAT_COLUMN_MAX_WIDTH : window.innerWidth);
    return Math.max(CHAT_COLUMN_MIN_WIDTH, surfaceWidth - CHAT_COLUMN_LEFT_PADDING - CHAT_INPUT_RIGHT_PADDING);
  }, []);
  const getResponsiveChatColumnWidth = useCallback(() => {
    const viewportWidth = typeof window === "undefined" ? CHAT_COLUMN_MAX_WIDTH : window.innerWidth;
    const fluidWidth = Math.min(920, Math.max(CHAT_COLUMN_DEFAULT_WIDTH, viewportWidth * 0.64));
    return Math.min(getChatColumnMaxWidth(), fluidWidth);
  }, [getChatColumnMaxWidth]);
  const getRenderedChatColumnWidth = useCallback(() => (
    chatSurfaceRef.current?.querySelector<HTMLElement>(".chat-column")?.getBoundingClientRect().width
      ?? getResponsiveChatColumnWidth()
  ), [getResponsiveChatColumnWidth]);
  const chatColumnResizer = useResizablePanel({
    ariaLabel: t("layout.resizeChatColumn"),
    cssVariable: "--chat-column-width",
    defaultWidth: CHAT_COLUMN_DEFAULT_WIDTH,
    getCurrentWidth: getRenderedChatColumnWidth,
    getDefaultWidth: getResponsiveChatColumnWidth,
    getMaxWidth: getChatColumnMaxWidth,
    growthDirection: "right",
    dragScale: 2,
    followDefaultWidth: true,
    proportional: true,
    maxWidth: Number.MAX_SAFE_INTEGER,
    minWidth: CHAT_COLUMN_MIN_WIDTH,
    panelRef: chatSurfaceRef,
    storageKey: "pi-chat-column-width",
    widthRef: chatColumnWidthRef,
  });

  // 稳定化 onEditContent 引用，配合 React.memo 防止历史消息重渲染
  const handleEditContent = useCallback((content: string, images?: Base64ImageAttachment[]) => {
    if (!images?.length) { chatInputRef?.current?.insertIfEmpty(content); return; }
    if (!chatInputRef?.current?.restoreCommandDraft({ value: content, files: [], images })) throw new Error(t("chatCommands.composerBusy"));
    chatInputRef.current.focus();
  }, [chatInputRef, t]);

  const {
    nestedCallsStore, data, loadSession, setPageTimingIds, loading, sessionHydrating, error, retrySessionLoad, messages, entryIds, modelChanges, streamState, replyHistorySettling, activeLeafId, switchHistoryBranch, forkHistoryQuestion,
    toolPermission, permissionSaving, handleToolPermission, toolReviews,
    agentRunning, backgroundSubagents, bashRunning, pendingBash, modelNames, modelList, modelError, modelThinkingLevels, modelThinkingLevelMaps, thinkingLevel,
    retryInfo, contextUsage, systemPromptBinding, systemPromptSelection, systemPromptSaving, forkingEntryId,
    isCompacting, compactionStartedAt, compactError, compactResult, displayModel: displayModelValue, sessionStats,
    slashCommands, slashCommandsLoading, slashCommandsError, commandCatalog, chatCommands, queuedMessages, capabilities,
    liveOutputFollowPaused,
    notices, extensionDialog, extensionCustomUi, extensionStatuses, extensionWidgets, respondToExtensionUi, sendExtensionCustomInput, liveWorkflowSnapshot, liveWorkflowCorrupt, sessionBundle,
    isAutoModelSelection,
    agentPhase, interruptedRunId, runInterruption,
    isNew,
    sessionIdRef, messagesEndRef, scrollContainerRef, activityClockRef, statusClock, connectActionEvents,
    lastUserMsgRef,
    pendingScrollToUserRef,
    handleSend, handleResumeInterrupted, handleDismissInterruption, handleAbort, handleWorkflowAction, handleFork, handleBranch, handleNavigate, handleRewindRecovery, handleModelChange, handleScrollToBottom, pauseHistoryFollow, handleDeleteMessage, deletingMessage,
    handleCompact, handleDismissCompactError, handleDismissCompactResult, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior, handleAbortCompaction,
    handlePendingInputAction,
    handleThinkingLevelChange, handleSystemPromptSelection, loadSlashCommands,
  } = useAgentSession({
    viewVisible: visible,
    workflowEnabled: laboratory.ready ? laboratory.planGoalEnabled : undefined,
    workflowReady: laboratory.ready,
    session, initialRunning, newSessionCwd, newSessionInitialModel,
    newSessionInitialSystemPromptSelection: initialPrompt?.systemPromptSelection ?? null,
    newSessionInitialPermissionMode: initialPrompt?.permissionMode,
    onAgentEnd, onPromptStarted, onSessionCreated, onSessionForked,
    modelsRefreshKey, chatInputRef, onBranchDataChange, onSystemPromptChange, onSessionStatsPanelOpen,
  });
  const sessionBusy = agentRunning || bashRunning;
  const sessionReadOnly = loading || sessionHydrating || Boolean(error) || Boolean(session?.id && !toolPermission);
  const insertReplyFollowUp = useCallback((text: string) => chatInputRef?.current?.insertQuotedText(text), [chatInputRef]);
  const replyInteraction = useReplyInteraction(laboratory.ready ? laboratory.intelligentUiEnabled : undefined, sessionBusy,
    sessionReadOnly || !chatInputRef ? undefined : insertReplyFollowUp,
    { sessionId: session?.id ?? sessionIdRef.current, leaf: activeLeafId, branched: data?.branched,
      connect: sessionReadOnly || sessionBusy || isCompacting ? undefined : connectActionEvents });
  const workflow = useWorkflow(session?.id ?? sessionIdRef.current, visible, sessionBusy, handleWorkflowAction, liveWorkflowSnapshot, sessionHydrating, liveWorkflowCorrupt, Boolean(sessionBundle));
  const [replaceGoalRequest, setReplaceGoalRequest] = useState<{ inlineObjective?: string } | null>(null);
  const [pausedGoalSubmission, setPausedGoalSubmission] = useState<PausedGoalPendingSubmission | null>(null);
  const currentWorkflowRun = workflow.snapshot?.current ?? null;
  const hasActiveGoal = Boolean(
    currentWorkflowRun?.kind === "goal"
    && currentWorkflowRun.status !== "completed"
    && currentWorkflowRun.status !== "cancelled",
  );
  const hasPausedGoal = Boolean(currentWorkflowRun?.kind === "goal" && currentWorkflowRun.status === "paused");
  const [browserWaiting, setBrowserWaiting] = useState(false);
  const historyRef = useRef<ChatHistoryHandle>(null);
  const { messages: historyMessages, entryIds: historyEntryIds, modelChanges: historyModelChanges,
    anchored: historyAnchored, page: historyPage, timeline: historyTimeline, jumpToEntry, jumpToLatest, loadTimeline,
  } = usePagedChatHistory({
    sessionId: session?.id, data, messages, entryIds, modelChanges, scrollContainer: scrollContainerRef,
    visible: visible && !historyVisible,
    preserveViewport: () => { pauseHistoryFollow(); historyRef.current?.preserveViewport(); },
    reloadTail: async () => { if (session?.id) await loadSession(session.id); }, onTimingIds: setPageTimingIds,
  });
  const responseTimings = useMemo(() => responseTaskTimings(historyMessages, chatCommands.taskTimings), [historyMessages, chatCommands.taskTimings]);
  const timingInReply = !sessionBusy && [...responseTimings.values()].some(timing =>
    timing.commandId === chatCommands.taskTiming?.commandId && timing.outcome && timing.finishedAt !== undefined);
  const busySinceRef = useRef<number | null>(null);
  const statusPhaseRef = useRef<string | null>(null);
  const statusPhaseSinceRef = useRef<number | null>(null);
  const [statusTick, setStatusTick] = useState(() => Date.now());
  useEffect(() => {
    if (sessionBusy) {
      if (statusClock?.runStartedAt != null) busySinceRef.current = statusClock.runStartedAt;
      else if (busySinceRef.current === null) busySinceRef.current = Date.now();
    } else {
      busySinceRef.current = null;
    }
    // Per-phase timing answers "how long has it been waiting on the model" and
    // "how long has this command been running" separately.
    const statusPhase = sessionBusy
      ? agentRunning ? (agentPhase?.kind ?? "agent") : "bash"
      : null;
    const authoritativePhaseStart = statusClock?.phaseKind === statusPhase
      ? statusClock.phaseStartedAt : null;
    if (statusPhase !== statusPhaseRef.current) {
      statusPhaseRef.current = statusPhase;
      statusPhaseSinceRef.current = statusPhase ? authoritativePhaseStart ?? Date.now() : null;
    } else if (authoritativePhaseStart !== null) {
      statusPhaseSinceRef.current = authoritativePhaseStart;
    }
  }, [agentPhase?.kind, agentRunning, bashRunning, sessionBusy, statusClock]);
  useEffect(() => {
    if (!visible || !sessionBusy) return;
    setStatusTick(Date.now());
    const timer = window.setInterval(() => setStatusTick(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [sessionBusy, visible]);
  const statusElapsedMs = statusPhaseSinceRef.current ? Math.max(0, statusTick - statusPhaseSinceRef.current) : 0;
  const statusIdleMs = sessionBusy
    ? Math.max(0, statusTick - Math.max(activityClockRef.current, busySinceRef.current ?? 0))
    : 0;
  const locallyClaimedInitialPromptRef = useRef<string | null>(null);
  const handleComposerSend = useCallback(async (...args: Parameters<typeof handleSend>) => {
    if (sessionReadOnly) return false;
    if (historyAnchored) void jumpToLatest();
    if (!args[4]?.length && !args[5]?.resumeInterrupted && !args[6] && !/^\s*[!/]/.test(args[0])) {
      const replyInputs = replyInteraction.followUpData?.(messages);
      if (replyInputs) args[5] = { ...args[5], replyInputs };
    }
    const accepted = await handleSend(...args);
    if (accepted !== false) onPromptSubmitted?.();
    return accepted;
  }, [handleSend, onPromptSubmitted, historyAnchored, jumpToLatest, sessionReadOnly, replyInteraction, messages]);
  const handleEditFailedMessage = useCallback(async (message: UserMessage) => {
    if (!message.recoveryDraft) return;
    const draft = message.recoveryDraft;
    const retryOfPromptIds = [...new Set([...(message.clientPromptId ? [message.clientPromptId] : []), ...(draft.retryOfPromptIds ?? [])])];
    if (!chatInputRef?.current?.restoreCommandDraft({ ...draft, retryOfPromptIds })) throw new Error(t("chatCommands.composerBusy"));
    if (await handleRewindRecovery(message)) chatInputRef.current.focus();
  }, [chatInputRef, handleRewindRecovery, t]);

  const retryInFlight = useRef(false);
  const [preparingRetry, setPreparingRetry] = useState(false);
  const retrySession = useRef(session?.id);
  retrySession.current = session?.id;
  useEffect(() => {
    retrySession.current = session?.id;
    return () => { retrySession.current = undefined; };
  }, [session?.id]);
  const handleRetryMessage = useCallback(async (message: UserMessage, entryId?: string) => {
    if (sessionBusy || retryInFlight.current) return;
    const id = session?.id;
    retryInFlight.current = true; setPreparingRetry(true);
    try {
      const payload = await prepareHistoryMessageRetry(message, id, entryId);
      if (retrySession.current !== id) return;
      await handleComposerSend(payload.message, payload.images, payload.files, undefined, payload.retryOfPromptIds, payload.commandInput);
    } finally { retryInFlight.current = false; setPreparingRetry(false); }
  }, [sessionBusy, session?.id, handleComposerSend]);

  const handleRetryWithoutImages = useCallback(async (message: UserMessage, entryId?: string) => {
    if (sessionBusy || retryInFlight.current) return;
    const id = session?.id;
    retryInFlight.current = true; setPreparingRetry(true);
    try {
      const payload = await prepareHistoryMessageRetry(message, id, entryId, true);
      if (retrySession.current !== id) return;
      await handleComposerSend(payload.message, undefined, payload.files, undefined, payload.retryOfPromptIds, payload.commandInput);
    } finally { retryInFlight.current = false; setPreparingRetry(false); }
  }, [sessionBusy, session?.id, handleComposerSend]);

  useEffect(() => {
    if (!laboratory.ready || !isNew || !initialPrompt || sessionBusy || isAutoModelSelection && !(initialPrompt.commandInput?.inputMode !== "text" && initialPrompt.message.trimStart().startsWith("/"))) return;
    if (locallyClaimedInitialPromptRef.current === initialPrompt.id) return;
    if (claimInitialPrompt && !claimInitialPrompt(initialPrompt.id)) return;
    locallyClaimedInitialPromptRef.current = initialPrompt.id;
    let initialDurable = false;
    const restoreInitial = () => !initialDurable && chatInputRef?.current?.restoreCommandDraft({ value: initialPrompt.message, files: initialPrompt.files ?? [], images: (initialPrompt.images ?? []).map(({ data, mimeType }) => ({ data, mimeType })), commandInput: persistentChatInputOptions(initialPrompt.commandInput), retryOfPromptIds: [...new Set([initialPrompt.id, ...(initialPrompt.retryOfPromptIds ?? [])])] });
    void handleSend(
      initialPrompt.message,
      initialPrompt.images,
      initialPrompt.files,
      () => { initialDurable = true; },
      initialPrompt.retryOfPromptIds,
      initialPrompt.commandInput,
    ).then(accepted => { if (accepted === false) restoreInitial(); else onPromptSubmitted?.(); }).catch(() => { restoreInitial(); });
  }, [claimInitialPrompt, handleSend, initialPrompt, isAutoModelSelection, isNew, onPromptSubmitted, sessionBusy, chatInputRef, laboratory.ready]);

  const [commandExecutionDialog, setCommandExecutionDialog] = useState<CommandExecutionData | null>(null);
  const commandActions = useMemo<ChatCommandCardActions>(() => ({
    retry: async record => {
      const draft = await chatCommands.restore(record);
      const accepted = await handleComposerSend(draft.value, draft.images.map(image => ({ ...image, previewUrl: "" })), draft.files, undefined, [...new Set([...(draft.retryOfPromptIds ?? []), record.idempotencyKey])], draft.commandInput);
      if (accepted === false) throw new Error(t("chatCommands.restoreFailed"));
    },
    restore: async (record, queryOnly) => {
      const draft = await chatCommands.restore(record);
      const restored = { ...draft, value: queryOnly ? record.operation?.afterPrompt ?? draft.value : draft.value,
        ...(queryOnly ? { commandInput: { inputMode: "text" as const } } : {}), retryOfPromptIds: [...new Set([...(draft.retryOfPromptIds ?? []), record.idempotencyKey])] };
      if (!chatInputRef?.current?.restoreCommandDraft(restored)) throw new Error(t("chatCommands.composerBusy"));
      chatInputRef.current.focus();
    },
    cancel: chatCommands.cancel,
    copy: chatCommands.copy,
    openStats: onSessionStatsPanelOpen,
  }), [chatCommands, handleComposerSend, chatInputRef, onSessionStatsPanelOpen, t]);
  useEffect(() => { onSlashCommandsChange?.(slashCommands); }, [onSlashCommandsChange, slashCommands]);

  useEffect(() => {
    // AppShell only reads availability. Saving session callbacks there can
    // keep the previous conversation's component tree alive after switching.
    onTaskControlsChange?.({ disabled: sessionBusy || sessionReadOnly });
  }, [onTaskControlsChange, sessionBusy, sessionReadOnly]);

  useEffect(() => () => onTaskControlsChange?.(null), [onTaskControlsChange]);
  useEffect(() => { onCapabilitiesChange?.(capabilities); }, [capabilities, onCapabilitiesChange]);
  useEffect(() => () => onCapabilitiesChange?.(null), [onCapabilitiesChange]);
  const latestErrorNotice = useMemo(() => {
    for (let index = notices.length - 1; index >= 0; index -= 1) {
      if (notices[index]?.type === "error") return notices[index]?.message ?? null;
    }
    return null;
  }, [notices]);
  const companionActivityStatus = deriveCompanionActivityStatus({
    error,
    hasErrorNotice: latestErrorNotice !== null,
    hasReviewRequest: Boolean(extensionDialog || extensionCustomUi),
    isBusy: sessionBusy,
    isCompacting,
    phase: agentPhase?.kind ?? null,
  });
  const companionActivityCause = companionActivityStatus === "failed"
    ? (error || latestErrorNotice || t("companion.activity.failedCause"))
    : companionActivityStatus === "review"
      ? t("companion.activity.reviewCause")
      : companionActivityStatus === "waiting"
        ? t("companion.activity.waitingCause")
        : companionActivityStatus === "running"
          ? (isCompacting ? t("companion.activity.compactingCause") : phaseLabel(agentPhase, t))
          : "";

  const companionSessionId = session?.id ?? sessionIdRef.current ?? undefined;
  const companionWasBusyRef = useRef(false);
  const companionPreviousStatusRef = useRef<CompanionActivity["status"]>("idle");
  const companionRunIdRef = useRef(0);
  const [companionActivityEvent, setCompanionActivityEvent] = useState<CompanionActivity["event"]>();
  const streamingReply = streamState.streamingMessage;
  const settledReply = messages.at(-1);
  const publishCharacterComposer = useCharacterDirectorState(
    characterWallpaperActivity,
    getCharacterSessionPhase({
      approval: Boolean(extensionDialog || extensionCustomUi || currentWorkflowRun?.status === "awaiting_approval"),
      retrying: Boolean(retryInfo || (modelError && sessionBusy)),
      tools: bashRunning || agentPhase?.kind === "running_tools" || agentPhase?.kind === "running_command",
      streamingText: streamState.isStreaming && streamingReply?.role === "assistant"
        && Boolean(streamingReply.content?.some((block) => block.type === "text" && block.text.length > 0)),
      busy: sessionBusy || isCompacting,
    }),
    companionActivityEvent?.key,
    companionActivityEvent?.kind,
    interruptedRunId !== null,
    settledReply?.role === "assistant" ? settledReply.stopReason : undefined,
  );

  useEffect(() => {
    const wasBusy = companionWasBusyRef.current;
    const previousStatus = companionPreviousStatusRef.current;
    let kind: NonNullable<CompanionActivity["event"]>["kind"] | null = null;

    if (companionActivityStatus === "failed" && previousStatus !== "failed") {
      kind = "failed";
    } else if (sessionBusy && !wasBusy) {
      companionRunIdRef.current += 1;
      kind = "started";
    } else if (!sessionBusy && wasBusy && companionActivityStatus !== "failed") {
      kind = "completed";
    }

    companionWasBusyRef.current = sessionBusy;
    companionPreviousStatusRef.current = companionActivityStatus;
    if (!kind) return;

    const runId = companionRunIdRef.current;
    const occurredAt = Date.now();
    setCompanionActivityEvent({
      kind,
      occurredAt,
      key: `${companionSessionId ?? "draft"}:${runId}:${kind}:${occurredAt}`,
    });
  }, [companionActivityStatus, companionSessionId, sessionBusy]);

  useEffect(() => {
    onCompanionActivityChange?.({
      status: companionActivityStatus,
      cause: companionActivityCause,
      ...(companionSessionId ? { sessionId: companionSessionId } : {}),
      ...(companionRunIdRef.current > 0 ? { runId: companionRunIdRef.current } : {}),
      ...(companionActivityEvent ? { event: companionActivityEvent } : {}),
    });
  }, [companionActivityCause, companionActivityEvent, companionActivityStatus, companionSessionId, onCompanionActivityChange]);

  useEffect(() => () => {
    onCompanionActivityChange?.({ status: "idle", cause: "" });
  }, [onCompanionActivityChange]);

  // Register the abort handler for the global Esc shortcut
  useEffect(() => {
    registerAbortHandler((sessionBusy || backgroundSubagents) && !historyVisible && visible ? handleAbort : null);
    return () => registerAbortHandler(null);
  }, [sessionBusy, backgroundSubagents, handleAbort, historyVisible, visible]);

  const [highlightedEntryId, setHighlightedEntryId] = useState<string | null>(null);
  const flowEnabled = laboratory.ready && laboratory.turnFlowEnabled;
  const [flowOpen, setFlowOpen] = useState(false);
  if (!flowEnabled && flowOpen) setFlowOpen(false);
  const [pendingHistoryFocus, setPendingHistoryFocus] = useState<string | null>(null);
  const handledFocusEntryRef = useRef<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const focusHistoryEntry = useCallback((id: string) => {
    if (!historyEntryIds.includes(id) && !historyPage) return false;
    setFlowOpen(false);
    pauseHistoryFollow();
    void jumpToEntry(id).then(found => { if (found) setPendingHistoryFocus(id); });
    return true;
  }, [historyEntryIds, jumpToEntry, historyPage, pauseHistoryFollow]);
  useEffect(() => {
    onHistoryControlsChange?.({ busy: sessionBusy || agentPhase?.kind === "stopping" || isCompacting || sessionReadOnly || deletingMessage || preparingRetry,
      entryIds: historyEntryIds, leafId: activeLeafId, switchBranch: switchHistoryBranch, forkQuestion: forkHistoryQuestion, focusEntry: focusHistoryEntry });
  }, [activeLeafId, agentPhase?.kind, deletingMessage, historyEntryIds, focusHistoryEntry, forkHistoryQuestion, isCompacting, onHistoryControlsChange, preparingRetry, sessionBusy, sessionReadOnly, switchHistoryBranch]);
  useEffect(() => () => onHistoryControlsChange?.(null), [onHistoryControlsChange]);
  useEffect(() => {
    if (!focusEntryId) return;
    const focusKey = (session?.id ?? "new") + ":" + focusEntryId;
    if (handledFocusEntryRef.current === focusKey) return;
    if (focusHistoryEntry(focusEntryId)) handledFocusEntryRef.current = focusKey;
  }, [focusEntryId, focusHistoryEntry, session?.id]);
  useEffect(() => {
    if (!pendingHistoryFocus || historyVisible || !visible) return;
    if (!historyEntryIds.includes(pendingHistoryFocus)) return;
    historyRef.current?.revealEntry(pendingHistoryFocus);
    setHighlightedEntryId(pendingHistoryFocus);
    setPendingHistoryFocus(null);
  }, [historyEntryIds, historyVisible, pendingHistoryFocus, visible]);
  useEffect(() => {
    if (!highlightedEntryId) return;
    const timer = window.setTimeout(() => setHighlightedEntryId(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [highlightedEntryId]);

  // Push session stats up to AppShell for the top bar.
  // Compare scalar fields to avoid loops from new object identity each render.
  const statsKey = sessionStats
    ? [
      sessionStats.sessionId,
      sessionStats.sessionFile ?? "",
      sessionStats.sessionName ?? "",
      sessionStats.userMessages,
      sessionStats.assistantMessages,
      sessionStats.toolCalls,
      sessionStats.toolResults,
      sessionStats.totalMessages,
      sessionStats.tokens.input,
      sessionStats.tokens.output,
      sessionStats.tokens.cacheRead,
      sessionStats.tokens.cacheWrite,
      sessionStats.tokens.total,
      sessionStats.cost ?? 0,
      sessionStats.costStatus ?? "",
    ].join("|")
    : null;
  const sessionStatsRef = useRef(sessionStats);
  sessionStatsRef.current = sessionStats;
  useEffect(() => {
    onSessionStatsChange?.(sessionStatsRef.current);
  }, [statsKey, onSessionStatsChange]);
  useEffect(() => () => { onSessionStatsChange?.(null); }, [onSessionStatsChange]);

  // Push context usage up to AppShell as well.
  const ctxKey = contextUsage
    ? `${contextUsage.percent ?? "null"}|${contextUsage.contextWindow}|${contextUsage.tokens ?? "null"}`
    : null;
  const contextUsageRef = useRef(contextUsage);
  contextUsageRef.current = contextUsage;
  useEffect(() => {
    onContextUsageChange?.(contextUsageRef.current);
  }, [ctxKey, onContextUsageChange]);
  useEffect(() => () => { onContextUsageChange?.(null); }, [onContextUsageChange]);

  const onDrop = useCallback((files: File[]) => {
    chatInputRef?.current?.addFiles(files);
  }, [chatInputRef]);

  const { isDragOver, handleDragEnter, handleDragOver, handleDragLeave, handleDrop } = useDragDrop(onDrop);

  const inputHistory = useMemo(() => {
    const seen = new Set<string>();
    const history: string[] = [];
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const text = getUserInputText(messages[i]);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      history.push(text);
      if (history.length >= 50) break;
    }
    return history.reverse();
  }, [messages]);
  const jumpToBottom = useCallback(() => {
    historyRef.current?.cancelNavigation();
    if (!historyAnchored) handleScrollToBottom();
    else void jumpToLatest().then(() => requestAnimationFrame(handleScrollToBottom));
  }, [handleScrollToBottom, historyAnchored, jumpToLatest]);

  const isEmptyNew = isNew && messages.length === 0 && !streamState.isStreaming && !sessionBusy;

  useEffect(() => {
    if (!visible || loading || isEmptyNew) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    let frame = 0;
    const updateVisibility = () => {
      frame = 0;
      const contentHeight = measureChatContentScrollHeight(container);
      const shouldShow = liveOutputFollowPaused || shouldShowScrollToBottom({
        scrollHeight: contentHeight,
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight,
        transientTailHeight: 0,
        threshold: SCROLL_TO_BOTTOM_THRESHOLD,
      });
      setShowScrollToBottom((current) => current === shouldShow ? current : shouldShow);
    };
    const scheduleUpdate = () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateVisibility);
    };

    container.addEventListener("scroll", scheduleUpdate, { passive: true });
    container.addEventListener(CHAT_TAIL_SPACER_CHANGE_EVENT, scheduleUpdate);
    container.addEventListener(CHAT_DISCLOSURE_SETTLE_EVENT, scheduleUpdate);
    const resizeObserver = new ResizeObserver(scheduleUpdate);
    resizeObserver.observe(container);
    const content = container.firstElementChild;
    if (content) resizeObserver.observe(content);
    const chatContent = container.querySelector<HTMLElement>("[data-chat-content]");
    if (chatContent && chatContent !== content) resizeObserver.observe(chatContent);
    scheduleUpdate();

    return () => {
      container.removeEventListener("scroll", scheduleUpdate);
      container.removeEventListener(CHAT_TAIL_SPACER_CHANGE_EVENT, scheduleUpdate);
      container.removeEventListener(CHAT_DISCLOSURE_SETTLE_EVENT, scheduleUpdate);
      resizeObserver.disconnect();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [visible, isEmptyNew, liveOutputFollowPaused, loading, scrollContainerRef, session?.id]);

  const messageCwd = session?.cwd ?? newSessionCwd ?? undefined;
  const isProjectlessChat = session?.projectless === true || isProjectlessChatCwd(messageCwd);
  const promptProjectRoot = isProjectlessChat ? null : session?.projectRoot ?? messageCwd;
  const newSessionProjectLabel = isProjectlessChat
    ? t("sidebar.chats")
    : messageCwd ? getProjectLabel(messageCwd) : t("projectMenu.noProject");

  const availableThinkingLevels = displayModelValue
    ? (modelThinkingLevels[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const currentThinkingLevelMap = displayModelValue
    ? (modelThinkingLevelMaps[`${displayModelValue.provider}:${displayModelValue.modelId}`] ?? null)
    : null;

  const visibleExtensionStatuses = extensionStatuses;
  const visionStatus = useMemo(() => findVisionAgentStatus(extensionStatuses), [extensionStatuses]);
  const visionFailed = visionStatus?.phase === "failed";
  const visionRetryIndex = visionFailed ? messages.findLastIndex(message => message.role === "user") : -1;
  const retryVisionAnalysis = useCallback(() => {
    const origin = messages[visionRetryIndex];
    if (origin?.role === "user") void handleRetryMessage(origin, entryIds[visionRetryIndex]).catch(() => {});
  }, [entryIds, handleRetryMessage, messages, visionRetryIndex]);

  const replySource = useMemo(() => {
    if (!session?.id || loading || error || sessionBusy || streamState.isStreaming || replyHistorySettling || isCompacting || extensionDialog || extensionCustomUi) return null;
    const source = latestReplySource(messages, entryIds, { allowPredictionOnly: true });
    return source ? { ...source, sessionId: session.id, leafId: activeLeafId ?? null } : null;
  }, [session?.id, loading, error, sessionBusy, streamState.isStreaming, replyHistorySettling, isCompacting, extensionDialog, extensionCustomUi, messages, entryIds, activeLeafId]);

  useLayoutEffect(() => {
    if (!visible || !replySource) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    let height = container.clientHeight;
    let wasAtBottom = container.scrollHeight - height - container.scrollTop <= 32;
    const onScroll = () => {
      // A resize itself can emit scroll events; compare against the last settled viewport.
      if (height === container.clientHeight) wasAtBottom = container.scrollHeight - height - container.scrollTop <= 32;
    };
    const observer = new ResizeObserver(() => {
      if (height === container.clientHeight) return;
      height = container.clientHeight;
      if (wasAtBottom) container.scrollTop = container.scrollHeight - height;
    });
    observer.observe(container);
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => { observer.disconnect(); container.removeEventListener("scroll", onScroll); };
  }, [visible, replySource, scrollContainerRef]);

  // Keep the composer independent of token/status-clock renders. Its own input,
  // model, queue and recovery state still update immediately.
  const composerContextControl = useMemo(() => isEmptyNew
    ? <NewSessionContextChip label={newSessionProjectLabel} title={isProjectlessChat ? undefined : messageCwd} />
    : null, [isEmptyNew, newSessionProjectLabel, isProjectlessChat, messageCwd]);
  const composerToolbarControl = useMemo(() => (
    <SystemPromptSelector selection={systemPromptSelection} binding={systemPromptBinding} sessionId={session?.id} projectRoot={promptProjectRoot}
      disabled={sessionBusy || sessionReadOnly || systemPromptSaving} onChange={handleSystemPromptSelection} />
  ), [systemPromptSelection, systemPromptBinding, session?.id, promptProjectRoot, sessionBusy, sessionReadOnly, systemPromptSaving, handleSystemPromptSelection]);

  const canOpenSideChat = Boolean(sideChatEnabled && session?.id && !sessionReadOnly && (messages.length > 0 || sessionBusy));
  useEffect(() => {
    if (!visible) return;
    const onInsertIntoMain = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text;
      if (!text?.trim()) return;
      chatInputRef?.current?.insertQuotedText(text);
    };
    window.addEventListener(PIORA_SIDE_CHAT_INSERT_MAIN_EVENT, onInsertIntoMain);
    return () => window.removeEventListener(PIORA_SIDE_CHAT_INSERT_MAIN_EVENT, onInsertIntoMain);
  }, [chatInputRef, visible]);

  const { queueAction, edit: editQueuedDraft, restore: restoreQueuedDraft } = chatCommands;
  const queueActions = useMemo<ChatCommandQueueActions>(() => ({
    cancel: async record => { await queueAction(record, "cancel"); },
    steer: async record => { await queueAction(record, "steer"); },
    edit: editQueuedDraft,
    save: async (record, text) => { await queueAction(record, "edit", text); },
    resume: async record => { await queueAction(record, "resume"); },
    ...(canOpenSideChat ? {
      openInSideChat: async (record) => {
        if (!onOpenSideChat) return;
        let activeRecord = record;
        let didPause = false;
        if (record.status === "queued" && !record.queuePaused) {
          activeRecord = await queueAction(record, "pause");
          didPause = true;
        }
        try {
          const draft = await restoreQueuedDraft(activeRecord);
          const fullText = (
            activeRecord.operation?.steps[0]?.status === "completed" && activeRecord.operation.afterPrompt
              ? activeRecord.operation.afterPrompt
              : draft.value
          ).trim();
          if (!fullText) {
            if (didPause) await queueAction(activeRecord, "resume").catch(() => {});
            return;
          }
          const result = await onOpenSideChat({
            initialPrompt: fullText,
            forceNew: true,
            durableSubmit: true,
            idempotencyKey: `side-transfer:${activeRecord.commandId}`,
          });
          if (result && !result.ok) {
            throw new Error(result.error || t("sideChat.createFailed", { error: "" }));
          }
        } catch (error) {
          if (didPause) {
            await queueAction(activeRecord, "resume").catch(() => {});
          }
          throw error;
        }
        await queueAction(activeRecord, "cancel");
      },
    } : {}),
  }), [canOpenSideChat, editQueuedDraft, onOpenSideChat, queueAction, restoreQueuedDraft, t]);
  const openPendingInSideChat = useCallback(async (item: { id: string; text: string }) => {
    const text = item.text.trim();
    if (!text || !onOpenSideChat) return;
    const result = await onOpenSideChat({
      initialPrompt: text,
      forceNew: true,
      durableSubmit: true,
      idempotencyKey: `side-transfer-pending:${item.id}`,
    });
    if (result && !result.ok) {
      throw new Error(result.error || t("sideChat.createFailed", { error: "" }));
    }
    await handlePendingInputAction(item.id, "delete");
  }, [handlePendingInputAction, onOpenSideChat, t]);
  const composerQueueContent = useMemo(() => (
    <ChatCommandQueue
      records={chatCommands.records}
      actions={queueActions}
      pendingMessages={queuedMessages}
      onPendingAction={handlePendingInputAction}
      onOpenPendingInSideChat={canOpenSideChat ? openPendingInSideChat : undefined}
    />
  ), [canOpenSideChat, chatCommands.records, handlePendingInputAction, openPendingInSideChat, queueActions, queuedMessages]);

  const chatInputElement = (
    <>
    <ToolReviewStatus reviews={toolReviews} />
    {chatCommands.connectionError && <div role="status" style={{ color: "var(--text-muted)", fontSize: "var(--text-xs)", padding: "6px 10px" }}>{chatCommands.connectionError}</div>}
    <div style={isEmptyNew ? undefined : { paddingLeft: isMobile ? CHAT_COLUMN_PADDING : CHAT_COLUMN_LEFT_PADDING, paddingRight: isMobile ? CHAT_COLUMN_PADDING : CHAT_INPUT_RIGHT_PADDING }}>
      <div className="chat-column">
        <SubagentSessionBar sessionId={session?.id} named={!!session?.identity} />
        <BackgroundTasksPill sessionId={session?.id} foregroundBusy={sessionBusy}>
          {!isEmptyNew && runChangesSummary}
        </BackgroundTasksPill>
        <ChatWorkflowDock
          sessionId={session?.id ?? sessionIdRef.current}
          snapshot={workflow.snapshot}
          busy={workflow.busy || sessionReadOnly}
          running={sessionBusy}
          enabled={laboratory.planGoalEnabled}
          settingsReady={laboratory.ready}
          error={!laboratory.ready && laboratory.error ? t("laboratory.error") : workflow.error}
          errorCode={!laboratory.ready && laboratory.error ? null : workflow.loadErrorCode}
          isMobile={isMobile}
          userInputRequest={extensionDialog?.method === "request_user_input" ? extensionDialog : null}
          onRespondUserInput={respondToExtensionUi}
          toolPermission={toolPermission}
          permissionSaving={permissionSaving}
          onToolPermissionChange={sessionReadOnly ? undefined : handleToolPermission}
          onAction={workflow.act}
          onAcceptSnapshot={workflow.accept}
          onRefresh={laboratory.ready ? workflow.refresh : laboratory.refresh}
          onResetCorrupt={laboratory.ready ? workflow.resetCorrupt : undefined}
          onOpenTaskChanges={onOpenTaskChanges}
          onFocusComposer={() => chatInputRef?.current?.focus()}
          onEnterGoalDraft={(inlineObjective) => chatInputRef?.current?.enterGoalDraftMode(inlineObjective)}
          replaceGoalRequest={replaceGoalRequest}
          onClearReplaceGoalRequest={() => setReplaceGoalRequest(null)}
          pausedGoalSubmission={pausedGoalSubmission}
          onClearPausedGoalSubmission={() => setPausedGoalSubmission(null)}
        />
      </div>
    </div>
    <ChatInput
      ref={chatInputRef}
      replySource={replySource}
      predictionActive={visible}
      variant={isEmptyNew ? "launcher" : "conversation"}
      placeholder={isEmptyNew ? t("newSession.placeholder") : undefined}
      contextControl={composerContextControl}
      toolbarControl={composerToolbarControl}
      queueContent={composerQueueContent}
      workflow={laboratory.planGoalEnabled ? { mode: workflow.snapshot?.mode ?? "agent", turnBudget: workflow.snapshot?.turnBudget ?? DEFAULT_WORKFLOW_TURN_BUDGET } : undefined}
      workflowEnabled={laboratory.ready ? laboratory.planGoalEnabled : undefined}
      workflowBusy={workflow.busy}
      hasActiveGoal={hasActiveGoal}
      hasPausedGoal={hasPausedGoal}
      workflowAutoContinuing={Boolean(workflow.snapshot?.autoContinuing)}
      onWorkflowModeChange={(mode) => {
        if (session?.id && workflow.snapshot && !sessionBusy && workflow.snapshot.mode !== mode && !hasActiveGoal) {
          void workflow.configureMode(mode);
        }
      }}
      onRequestGoalReplace={(inlineObjective) => setReplaceGoalRequest({ inlineObjective })}
      onRequestPausedGoalResume={(pending) => setPausedGoalSubmission(pending)}
      surfacePlacement="main"
      sideChatEnabled={Boolean(sideChatEnabled)}
      canOpenSideChat={canOpenSideChat}
      onOpenSideChat={(initialPrompt) => onOpenSideChat?.({
        ...(initialPrompt ? { initialPrompt, durableSubmit: true } : {}),
        forceNew: Boolean(initialPrompt),
      })}
      sendDisabled={sessionReadOnly || !laboratory.ready || workflow.busy || laboratory.planGoalEnabled && Boolean((session?.id ?? sessionIdRef.current) && !workflow.snapshot)}
      onSend={handleComposerSend}
      onCharacterActivity={publishCharacterComposer}
      onQueueInput={chatCommands.submit}
      commandCatalog={commandCatalog}
      slashCommandsError={slashCommandsError}
      onAbort={handleAbort}
      isStopping={agentPhase?.kind === "stopping"}
      onSteer={agentRunning ? handleSteer : undefined}
      onFollowUp={agentRunning ? handleFollowUp : undefined}
      onPromptWithStreamingBehavior={agentRunning ? handlePromptWithStreamingBehavior : undefined}
      isStreaming={sessionBusy}
      model={displayModelValue}
      isAutoModelSelection={isAutoModelSelection}
      modelNames={modelNames}
      modelList={modelList}
      modelError={modelError}
      onModelChange={sessionReadOnly ? undefined : handleModelChange}
      onOpenModels={onOpenModels}
      onOpenBackgroundTasks={session?.id ? () => openBackgroundTasksDrawer(session.id) : undefined}
      onCompact={session && !sessionReadOnly ? handleCompact : undefined}
      onAbortCompaction={handleAbortCompaction}
      isCompacting={isCompacting}
      compactionStartedAt={compactionStartedAt}
      compactError={compactError}
      onDismissCompactError={handleDismissCompactError}
      compactResult={compactResult}
      onDismissCompactResult={handleDismissCompactResult}
      thinkingLevel={thinkingLevel}
      toolPermission={toolPermission}
      permissionSaving={permissionSaving}
      onToolPermissionChange={sessionReadOnly ? undefined : handleToolPermission}
      onThinkingLevelChange={(session || isNew) && !sessionReadOnly ? handleThinkingLevelChange : undefined}
      availableThinkingLevels={availableThinkingLevels}
      thinkingLevelMap={currentThinkingLevelMap}
      retryInfo={retryInfo}
      inputHistory={inputHistory}
      slashCommands={slashCommands}
      slashCommandsLoading={slashCommandsLoading}
      onLoadSlashCommands={loadSlashCommands}
      draftKey={session?.id ?? newChatDraftKey}
      cwd={session?.cwd ?? newSessionCwd}
      contextUsage={contextUsage}
      sessionStats={sessionStats}
      extensionStatuses={visibleExtensionStatuses}
    />
    </>
  );

  const aboveEditorWidgets = extensionWidgets.filter((widget) => widget.placement !== "belowEditor");
  const belowEditorWidgets = extensionWidgets.filter((widget) => widget.placement === "belowEditor");
  const taskPhase = isCompacting ? t("chat.compacting") : extensionDialog ? t("chat.taskDuration.waitingInput") : retryInfo ? t("chat.retrying", { attempt: retryInfo.attempt, max: retryInfo.maxAttempts }) : workflow.snapshot?.mode === "plan" && agentPhase?.kind !== "stopping" && agentPhase?.kind !== "running_tools" ? t("workflow.plan.planningShimmer") : phaseLabel(agentPhase, t);

  const loadError = error ? (
    <div className="session-history-status">
      <div role="alert">
        <div>{t("chat.sessionSwitchFailed")}</div>
        {error !== t("chat.sessionSwitchFailed") ? <div className="text-text-muted">{error}</div> : null}
      </div>
      <button type="button" onClick={retrySessionLoad}>{t("common.retry")}</button>
    </div>
  ) : null;

  return (
    <NestedToolCallsContext.Provider value={nestedCallsStore}>
    <div
      ref={chatSurfaceRef}
      data-chat-surface
      data-chat-column-fill={fillChatColumn}
      data-session-id={session?.id}
      className="relative flex h-full flex-col overflow-hidden"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex animate-[drop-zone-in_0.15s_ease_both] items-center justify-center bg-[rgba(37,99,235,0.06)] backdrop-blur-[1px]">
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            {[0, 0.8, 1.6].map((delay) => (
              <div
                key={delay}
                className="absolute h-[720px] w-[720px] rounded-full border-[1.5px] border-solid border-[rgba(37,99,235,0.5)] animate-[drop-ripple_2.4s_ease-out_infinite_backwards]"
                style={{ transformOrigin: "center", animationDelay: `${delay}s` }}
              />
            ))}
          </div>
          <svg
            width="280" height="280" viewBox="0 0 140 140" fill="none" xmlns="http://www.w3.org/2000/svg"
            className="drop-shadow-[0_6px_18px_rgba(37,99,235,0.18)]"
          >
            <rect x="28" y="44" width="84" height="60" rx="8" fill="rgba(37,99,235,0.08)" stroke="rgba(37,99,235,0.50)" strokeWidth="1.8"/>
            <path d="M36 100 L54 72 L68 88 L80 74 L104 100Z" fill="rgba(37,99,235,0.16)" stroke="rgba(37,99,235,0.40)" strokeWidth="1.4" strokeLinejoin="round"/>
            <circle cx="96" cy="58" r="8" fill="rgba(37,99,235,0.22)" stroke="rgba(37,99,235,0.55)" strokeWidth="1.6"/>
            <g stroke="rgba(37,99,235,0.45)" strokeWidth="1.4" strokeLinecap="round">
              <line x1="96" y1="46" x2="96" y2="43"/>
              <line x1="96" y1="70" x2="96" y2="73"/>
              <line x1="84" y1="58" x2="81" y2="58"/>
              <line x1="108" y1="58" x2="111" y2="58"/>
              <line x1="87.5" y1="49.5" x2="85.4" y2="47.4"/>
              <line x1="104.5" y1="66.5" x2="106.6" y2="68.6"/>
              <line x1="104.5" y1="49.5" x2="106.6" y2="47.4"/>
              <line x1="87.5" y1="66.5" x2="85.4" y2="68.6"/>
            </g>
          </svg>
        </div>
      )}

      <BrowserHandoffNotice sessionId={session?.id} busy={sessionBusy} visible={visible} deferInitialFetch={sessionHydrating} initialState={sessionBundle?.browserWait} onWaitingChange={setBrowserWaiting} />
      {extensionDialog && extensionDialog.method !== "request_user_input" ? (
        <ExtensionDialog request={extensionDialog} onRespond={respondToExtensionUi} />
      ) : null}

      {extensionCustomUi && (
        <ExtensionCustomPanel
          request={extensionCustomUi}
          onInput={sendExtensionCustomInput}
        />
      )}

      {!isMobile && !flowOpen && !fillChatColumn ? (
        <div
          {...chatColumnResizer.separatorProps}
          aria-label={t("layout.resizeChatColumnLeft")}
          className={`chat-column-resize-handle is-left${chatColumnResizer.isResizing ? " is-resizing" : ""}`}
          data-resize-growth-direction="left"
          title={`${t("layout.resizeChatColumnLeft")}: ${t("layout.resizeHint")}`}
        />
      ) : null}

      {isEmptyNew ? (
        <NewSessionLauncher
          projectLabel={newSessionProjectLabel}
          projectPath={isProjectlessChat ? null : messageCwd}
        >
          <div>
            {loadError}
            <NoticeShelf notices={notices} />
            {chatCommands.records.map(record => <ChatCommandCard key={record.commandId} record={record} actions={commandActions} />)}
            {chatInputElement}
          </div>
        </NewSessionLauncher>
      ) : (
      <>
      <BrowserPreviewScope visible={visible && !historyVisible && !browserWaiting && !sessionReadOnly}
        flow={flowOpen} anchored={historyAnchored} running={agentRunning && agentPhase?.kind !== "stopping"} stop={handleAbort}>
      <TurnFlow enabled={flowEnabled} open={flowOpen} onChange={setFlowOpen} sessionId={session?.id ?? sessionIdRef.current ?? undefined}
        messages={messages} entryIds={entryIds} timeline={historyTimeline} loadTimeline={loadTimeline} leafId={data?.leafId}
        active={agentRunning} phase={taskPhase} agentPhase={agentPhase} timings={chatCommands.taskTimings}
        live={streamState.isStreaming ? streamState.streamingMessage as AgentMessage : null}>
      <div className="relative flex flex-1 overflow-hidden">
        <div id="chat-scroll-container" ref={scrollContainerRef} className="chat-scroll-container flex-1 overflow-y-auto pt-4">
          <SideChatSelectionMenu
            containerRef={scrollContainerRef}
            enabled={canOpenSideChat}
            onAskSelection={(selectedText) => {
              void onOpenSideChat?.({ quotedSelection: selectedText, forceNew: true });
            }}
          />
          <div style={{ padding: `0 ${isMobile ? CHAT_COLUMN_PADDING : CHAT_COLUMN_RIGHT_PADDING}px 0 ${CHAT_COLUMN_LEFT_PADDING}px` }}>
            <div className="chat-column">
              <div data-chat-content="" style={{ display: "flow-root" }}>
              {loadError}
              {loading && !messages.length ? (
                <div className="session-history-status session-loading-indicator" role="status">{t("chat.loadingSession")}</div>
              ) : null}
              {!loading && !error && !messages.length && !sessionBusy && session?.identity && <DirectWelcome profile={session.identity}/>}
              <ExtensionWidgets widgets={aboveEditorWidgets} />

            {messages.length > 0 || !loading && !error ? <ReplyInteractionContext.Provider value={replyInteraction}><ChatHistory
              visible={visible}
              key={session?.id ?? sessionIdRef.current ?? "new"}
              operations={chatCommands.records} commandActions={commandActions}
              responseTimings={responseTimings}
              modelChanges={historyModelChanges}
              messages={historyMessages} hasOlderHistory={Boolean(historyPage?.older)}
              leadingAssistantEntryId={historyPage?.leadingAssistantEntryId} compactProcess={compactProcess}
              interruptionId={historyAnchored ? null : interruptedRunId}
              streamingMessage={!historyAnchored && streamState.isStreaming ? streamState.streamingMessage as AgentMessage : null}
              entryIds={historyEntryIds} busy={sessionBusy} streaming={!historyAnchored && streamState.isStreaming}
              isNew={isNew} forkingEntryId={forkingEntryId} highlightedEntryId={highlightedEntryId}
              lastUserMsgRef={lastUserMsgRef} pendingScrollToUserRef={pendingScrollToUserRef} scrollContainer={scrollContainerRef} handleRef={historyRef}
              modelNames={modelNames} modelList={modelList} onSelectModel={sessionReadOnly ? undefined : handleModelChange} onOpenModels={onOpenModels} cwd={messageCwd} onOpenFile={onOpenFile}
              onBranch={deletingMessage || sessionReadOnly ? undefined : handleBranch} onFork={deletingMessage || sessionReadOnly ? undefined : handleFork} onNavigate={deletingMessage || sessionReadOnly ? undefined : handleNavigate} onEditContent={handleEditContent}
              onEditFailed={handleEditFailedMessage} onRetry={handleRetryMessage} onRetryWithoutImages={handleRetryWithoutImages} retryDisabled={sessionBusy || sessionReadOnly || deletingMessage || preparingRetry}
              onDeleteMessage={handleDeleteMessage} deleteDisabled={sessionBusy || sessionReadOnly || deletingMessage || isCompacting || preparingRetry}
              sessionId={session?.id ?? sessionIdRef.current ?? undefined} onOpenAutomation={onOpenAutomation} onOpenCommandExecution={setCommandExecutionDialog}
              completedGoal={workflow.snapshot?.completedGoal ?? null}
              runInterruption={runInterruption}
              onContinueInterrupted={sessionBusy || sessionReadOnly ? undefined : handleResumeInterrupted}
            /></ReplyInteractionContext.Provider> : null}

            {!sessionBusy && !streamState.isStreaming && runInterruption && shouldShowTailInterruptionBanner(messages, runInterruption) && (
              <InterruptionNotice
                interruption={runInterruption}
                hasToolProgress={messages.length > 0 ? hasTurnToolProgress(messages, messages.length - 1) : false}
                disabled={sessionBusy || sessionReadOnly || deletingMessage || preparingRetry}
                onContinue={sessionReadOnly ? undefined : handleResumeInterrupted}
                onDismiss={handleDismissInterruption}
              />
            )}

            {agentRunning && (agentPhase?.kind === "stopping" || ((!streamState.streamingMessage || statusIdleMs >= STATUS_STALL_AFTER_MS) && visionStatus?.phase !== "failed")) && (
              visionStatus && agentPhase?.kind !== "stopping" ? (
                <VisionAgentStatus status={visionStatus} t={t} />
              ) : (
                <StatusPulse compact={compactProcess} label={browserWaiting ? t("chat.browserWaiting") : workflow.snapshot?.mode === "plan" && agentPhase?.kind !== "stopping" && agentPhase?.kind !== "running_tools" ? t("workflow.plan.planningShimmer") : phaseLabel(agentPhase, t)} elapsedMs={statusElapsedMs} idleMs={browserWaiting ? 0 : statusIdleMs} retryInfo={retryInfo} t={t} />
              )
            )}

            {visionStatus?.phase === "failed" && (
              <VisionAgentStatus
                status={visionStatus}
                t={t}
                onRetry={visionRetryIndex >= 0 ? retryVisionAnalysis : undefined}
                onConfigure={onOpenModels ? () => onOpenModels() : undefined}
                retryDisabled={sessionBusy}
              />
            )}

            {bashRunning && !pendingBash && (
              <StatusPulse compact={compactProcess} label={t("chat.runningCommand")} elapsedMs={statusElapsedMs} idleMs={statusIdleMs} retryInfo={null} t={t} />
            )}

            {pendingBash && (
              <CompactProcessContext.Provider value={compactProcess}><MessageView
                message={{
                  role: "bashExecution",
                  command: pendingBash.command,
                  output: pendingBash.output ?? "",
                  excludeFromContext: pendingBash.excludeFromContext,
                } as BashExecutionMessage}
                sessionId={session?.id ?? sessionIdRef.current ?? undefined}
                cwd={messageCwd}
                onOpenCommandExecution={setCommandExecutionDialog}
              /></CompactProcessContext.Provider>
            )}

            {chatCommands.loadMore && <button type="button" onClick={() => void chatCommands.loadMore?.()} style={{ color: "var(--text-muted)", fontSize: "var(--text-xs)" }}>{t("chatCommands.more")}</button>}

            <div ref={messagesEndRef} />
            </div>
            </div>
          </div>
        </div>
        {isMobile ? null : (
          <div
            className="chat-scroll-rail-layout"
            style={{ right: CHAT_MINIMAP_WIDTH, padding: `0 ${CHAT_COLUMN_RIGHT_PADDING}px 0 ${CHAT_COLUMN_LEFT_PADDING}px` }}
          >
            <div className="chat-column chat-scroll-rail-anchor">
              <ChatScrollRail
                ariaLabel={t("chat.scrollRail")}
                scrollContainer={scrollContainerRef}
              />
            </div>
          </div>
        )}
        {isMobile ? null : (
          <RenderErrorBoundary
            resetKey={`minimap:${messages.length}:${messages.length > 0 ? messageFingerprint(messages[messages.length - 1], entryIds[entryIds.length - 1]) : "empty"}`}
            fallbackLabel={t("chat.messageRenderFailed")}
          >
            <ChatMinimap
              messages={historyMessages}
              entryIds={historyEntryIds}
              timeline={historyTimeline}
              scrollContainer={scrollContainerRef}
              onRevealEntry={focusHistoryEntry}
              onOpenTimeline={loadTimeline}
            />
          </RenderErrorBoundary>
        )}
        {showScrollToBottom || historyAnchored ? (
          <div
            className="chat-scroll-to-bottom-layer"
            style={{ right: isMobile ? 0 : CHAT_MINIMAP_WIDTH }}
          >
            <button
              type="button"
              className="chat-scroll-to-bottom"
              onClick={jumpToBottom}
              aria-label={t(liveOutputFollowPaused && !historyAnchored ? "chat.resumeAutoScroll" : "chat.scrollToBottom")}
              title={t(liveOutputFollowPaused && !historyAnchored ? "chat.resumeAutoScroll" : "chat.scrollToBottom")}
            >
              <AliIcon name="arrowdown" size={16} />
            </button>
          </div>
        ) : null}
      </div>

      </TurnFlow>
      </BrowserPreviewScope>
      <div className="relative" data-chat-composer-area>
        <div
          style={{
            padding: `0 ${CHAT_COLUMN_PADDING}px 0 ${CHAT_COLUMN_LEFT_PADDING}px`,
            paddingRight: isMobile ? CHAT_COLUMN_PADDING : CHAT_INPUT_RIGHT_PADDING,
          }}
        >
          <div className="chat-column">
            <NoticeShelf notices={notices} />
            <TaskDuration
              locale={locale}
              key={session?.id ?? sessionIdRef.current ?? "new"}
              timing={chatCommands.taskTiming}
              hideSettled={timingInReply}
              busy={sessionBusy}
              startedAt={statusClock?.runStartedAt ?? busySinceRef.current}
              tokensPerSecond={agentRunning && streamState.isStreaming && streamState.streamingMessage?.role === "assistant"
                && !isCompacting && !retryInfo && agentPhase?.kind !== "stopping"
                ? streamState.streamingMessage.streamingMetrics?.tokensPerSecond : null}
              phase={taskPhase}
              t={t}
            />
            <ExtensionWidgets widgets={belowEditorWidgets} />
          </div>
        </div>
        {chatInputElement}
      </div>
      </>
      )}
      {commandExecutionDialog ? <CommandExecutionDialog data={commandExecutionDialog} onClose={() => setCommandExecutionDialog(null)} /> : null}
    </div>
    </NestedToolCallsContext.Provider>
  );
}

function ExtensionWidgets({ widgets }: { widgets: Array<{ key: string; lines: string[] }> }) {
  if (widgets.length === 0) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 10 }}>
      {widgets.map((widget) => (
        <div
          key={widget.key}
          style={{
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-control)",
            background: "var(--bg-panel)",
            overflow: "hidden",
          }}
        >
          <div style={{ padding: "5px 9px", borderBottom: "1px solid var(--border)", color: "var(--text-dim)", fontSize: "var(--text-xs)", fontFamily: "var(--font-mono)" }}>
            {widget.key}
          </div>
          <pre style={{ margin: 0, padding: "8px 9px", color: "var(--text-muted)", fontSize: "var(--text-sm)", lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-word", fontFamily: "var(--font-mono)" }}>
            {widget.lines.join("\n")}
          </pre>
        </div>
      ))}
    </div>
  );
}

function NoticeShelf({ notices }: { notices: NoticeItem[] }) {
  const { t } = useI18n();
  if (notices.length === 0) return null;
  return (
    <div className="notice-shelf">
      {notices.map((notice, index) => {
        const timeout = notice.type === "error" ? modelTimeoutDisplay(notice.message) : null;
        return (
          <div
            key={notice.id}
            className="notice-shelf-item"
            data-tone={notice.type}
            style={{
              marginBottom: index === notices.length - 1 ? 0 : 6,
              animation: notice.exiting
                ? "notice-shelf-out 0.18s ease-in forwards"
                : "notice-shelf-in 0.18s ease-out both",
            }}
          >
            <AliIcon name={notice.type === "error" || notice.type === "warning" ? "warning" : notice.type === "success" ? "check" : "info"} size={13} className="notice-shelf-icon" />
            <span className="notice-shelf-message">
              {timeout ? t(timeout.key, "seconds" in timeout ? { seconds: timeout.seconds } : undefined) : notice.message}
            </span>
          </div>
        );
      })}
    </div>
  );
}
