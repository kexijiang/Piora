"use client";
import { PromptErrorNotices } from "@/lib/prompt-error-notices";
import { retryInfoFromEvent, type RetryInfo } from "@/lib/rpc/rpm-limit";
import { refreshBrowserPreview } from "@/lib/browser/preview-signals";
import { getAssistantErrorMessage } from "@/lib/message-display";
import { DEFAULT_TOOL_PERMISSION_CHANGED, notifyDefaultToolPermissionChanged, saveDefaultToolPermission } from "./useDefaultToolPermission";
import { useDirectModelChanges } from "./useDirectModelChanges";
import { isPermissionMode, type PermissionMode, type ToolPermissionState } from "@/lib/tool-permission-policy";
import { NestedToolCallsStore } from "@/lib/nested-tool-calls";
import type { ToolReviewRecord } from "@/lib/tool-review-types";

import { createAgentEventDecoder } from "@/lib/agent-event-transport";
import { createSharedCommandStreamChannel } from "@/lib/shared-command-stream";
import { savePendingPrompt, dismissPendingPrompt, readPendingPrompts, mergePendingPrompts, replaceFailedPromptMessage, confirmPendingPrompts, type PendingPrompt } from "@/lib/prompt-recovery";

import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo, useReducer } from "react";
import { cancelPendingSessionPrefetch, forgetSessionHistory, invalidatePrefetchedSession, notifySessionHistoryChanged, peekSessionHistory, peekSessionSwitchView, retainSessionHistory, takePrefetchedSession } from "@/lib/session-prefetch";
import { chatHistoryUrl, isSessionChatHistory, readChatHistorySnapshot, restoreChatHistory, type SessionData } from "@/lib/chat-history-client";
import type {
  AgentMessage,
  ExtensionStatusItem,
  ExtensionUiRequest,
  ExtensionWidgetItem,
  SessionInfo,
  SessionTreeNode,
} from "@/lib/types";
import { normalizeToolCalls } from "@/lib/normalize";
import { formatModelFallback, readModelFallback, type ModelChangeNotice, type ModelFallbackNotice } from "@/lib/model-change-notices";
import { AgentCommandError, createAgentSessionRequest, sendAgentCommand } from "@/lib/agent-client";
import type { AbortReceipt, DispatchReceipt, PromptCancellationReceipt } from "@/lib/session-message-types";
import { setDraft, type ChatDraft } from "@/lib/draft-store";
import { reduceAgentPhase, type AgentPhase } from "@/lib/agent-phase";
import { isRunProgressEvent, type RunStatusClock } from "@/lib/run-progress";
import { useI18n } from "@/hooks/useI18n";
import { useExtensionDialog } from "@/hooks/useExtensionDialog";
import { markBackgroundTaskChanged, markSubagentChanged } from "@/hooks/useTaskStatus";
import { useChatCommandOperations } from "@/hooks/useChatCommandOperations";
import { beginInterruptSubmission, type PromptSubmission } from "./session/interrupt-submission";
import type { ChatStateBundle } from "@/lib/session-index/state-bundle-types";
import { chatTimingPromptIds, fetchChatStateBundle, fetchChatStateFallback } from "./session/session-state-client";
import {
  EVENT_STREAM_CONNECT_TIMEOUT_MS,
  EVENT_STREAM_RETRY_DELAY_MS,
  EventStreamConnectionError,
  logEventStreamHandshakeFailure,
  observeEventStreamNonBlocking,
  shouldRetryEventStreamHandshake,
  type EventStreamCloseReason,
  type EventStreamConnectionResult,
  type EventStreamConnectionStatus,
  type ManagedEventSource,
} from "./session/event-stream-connection";
import { createChatCommandCatalog, persistentChatInputOptions } from "@/lib/chat-command-input";
import { resolveSlashCommandCatalog } from "@/lib/commands";
import type { ChatCommandCatalog, ChatCommandView, ChatInputOptions } from "@/lib/chat-command-types";
import type { WorkflowAction, WorkflowPromptOptions, WorkflowSnapshot, WorkflowStateStatus } from "@/lib/workflow-types";
import { classifyWorkflowLoadException, parseWorkflowLoadResponseError } from "@/lib/workflow-client-error";
import { clearWorkflowSnapshotCache, mergeWorkflowSnapshot } from "@/lib/workflow/client-cache";
import {
  buildInterruptionResumePrompt,
  interruptionFromCommandState,
  type RunInterruptionInfo,
} from "@/lib/prompt-interruption";
import { extractAppendedCustomMessage } from "@/lib/workflow/goal-continuation";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { estimateProjectedSessionContextUsage, mergeContextUsageWithEstimate } from "@/lib/context-usage";
import { isPromptMaterialRuntimeMessage, type PromptMaterialReference } from "@/lib/prompt-material-format";
import { isProjectlessChatCwd } from "@/lib/projectless-chat-path";
import { fetchModelCatalog, MODEL_PROVIDER_NAMES_CHANGED, type ModelCatalogEntry } from "@/lib/model-catalog-client";
import {
  applySessionCapabilitySelectionToState,
  createDefaultSessionCapabilitiesState,
  type SessionCapabilitiesState,
  type SessionCapabilitySelection,
} from "@/lib/session-capabilities";
import { runModelChange } from "@/lib/model-change-coordinator";
import { useLiveOutputAutoScrollPreference } from "@/hooks/useLiveOutputAutoScrollPreference";
import { useRetainSessionSwitchView } from "@/hooks/useRetainSessionSwitchView";
import {
  CHAT_DISCLOSURE_SCROLL_EVENT,
  CHAT_DISCLOSURE_SETTLE_EVENT,
  CHAT_DISCLOSURE_TOGGLE_EVENT,
  CHAT_TAIL_SPACER_SYNC_EVENT,
  clampLiveTailScrollPosition,
  getChatScrollKeyDirection,
  getChatWheelDirection,
  isChatScrollRailTarget,
  measureChatContentScrollHeight,
  nestedChatCanScroll,
  scrollLiveTailKey,
  scrollLiveTailWheel,
  setLiveTailPinnedScrollTop,
  type ChatDisclosureSettleDetail,
} from "@/lib/chat-scroll";
import { CHAT_BOTTOM_FOLLOW_EVENT, followChatBottom, observeChatBottomLayout } from "@/lib/chat-bottom-follow";
import type {
  SessionSystemPromptBinding,
  SystemPromptSelection,
} from "@/lib/system-prompt-types";

export type { AgentPhase } from "@/lib/agent-phase";

interface StreamingState {
  isStreaming: boolean;
  streamingMessage: Partial<AgentMessage> | null;
}

type StreamAction =
  | { type: "start" }
  | { type: "resume" }
  | { type: "clear_preview"; message: Partial<AgentMessage> }
  | { type: "update"; message: Partial<AgentMessage> }
  | { type: "end" }
  | { type: "reset" };

function streamReducer(state: StreamingState, action: StreamAction): StreamingState {
  switch (action.type) {
    case "start":
      return { isStreaming: true, streamingMessage: null };
    case "resume":
      return { ...state, isStreaming: true };
    case "clear_preview":
      return state.streamingMessage === action.message ? { ...state, streamingMessage: null } : state;
    case "update":
      return { isStreaming: true, streamingMessage: action.message };
    case "end":
    case "reset":
      return { isStreaming: false, streamingMessage: null };
    default:
      return state;
  }
}

interface AgentEvent {
  type: string;
  [key: string]: unknown;
}

interface CompactCommandResult {
  tokensBefore?: number;
  estimatedTokensAfter?: number;
}

interface LastAssistantTextResponse {
  text?: string;
}

type AgentStateResponse = {
  activePromptRunId?: string;
  stats?: SessionStatsInfo;
  model?: { provider: string; id: string };
  modelFallbacks?: ModelFallbackNotice[];
  runId?: string;
  contextUsage?: ContextUsage | null;
  systemPrompt?: string;
  systemPromptBinding?: SessionSystemPromptBinding | null;
  thinkingLevel?: string;
  isStreaming?: boolean;
  isPromptRunning?: boolean;
  subagentsRunning?: boolean;
  isBashRunning?: boolean;
  isCompacting?: boolean;
  compactionStartedAt?: number | null;
  runtime?: string;
  runStartedAt?: number | null;
  statusPhaseKind?: RunStatusClock["phaseKind"];
  statusPhaseStartedAt?: number | null;
  lastProgressAt?: number | null;
  activeTools?: { id: string; name: string }[];
  extensionStatuses?: ExtensionStatusItem[];
  extensionWidgets?: ExtensionWidgetItem[];
  queuedMessages?: { steering?: string[]; followUp?: string[]; pendingInputs?: PendingInput[] } | null;
  capabilities?: SessionCapabilitiesState;
  toolPermission?: ToolPermissionState;
  lastPromptFailed?: boolean;
  lastPromptErrorSummary?: string;
  lastRunInterruption?: RunInterruptionInfo | null;
};

type ChatRuntimeResponse = {
  running: boolean;
  state?: AgentStateResponse;
  workflowSnapshot?: WorkflowSnapshot | null;
  workflowStateStatus?: WorkflowStateStatus;
  toolPermission?: ToolPermissionState;
  toolReviews?: ToolReviewRecord[];
};

export interface PendingInput { id: string; commandId?: string; text: string; kind: "steer" | "followUp" }
export interface QueuedMessages {
  pendingInputs?: PendingInput[];
  steering: string[];
  followUp: string[];
}

function normalizeQueuedMessages(q?: { steering?: string[]; followUp?: string[]; pendingInputs?: PendingInput[] } | null): QueuedMessages {
  return { steering: q?.steering ?? [], followUp: q?.followUp ?? [], ...(q?.pendingInputs ? { pendingInputs: q.pendingInputs } : {}) };
}

function appendQueuedMessage(current: QueuedMessages, kind: "steering" | "followUp", message: string): QueuedMessages {
  return { ...current, [kind]: [...current[kind], message] };
}

function removeLastQueuedMessage(current: QueuedMessages, kind: "steering" | "followUp", message: string): QueuedMessages {
  const index = current[kind].lastIndexOf(message);
  if (index === -1) return current;
  return {
    ...current,
    [kind]: [...current[kind].slice(0, index), ...current[kind].slice(index + 1)],
  };
}

type ExtensionUiDialogRequest = Extract<ExtensionUiRequest, { method: "request_user_input" | "select" | "confirm" | "input" | "editor" }>;
type ExtensionUiCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;
export type NoticeType = "info" | "success" | "warning" | "error";

export type NoticeItem = {
  id: string;
  message: string;
  type: NoticeType;
  exiting?: boolean;
};

type NoticeState = {
  visible: NoticeItem[];
  pending: NoticeItem[];
};

type NoticeAction =
  | { type: "add"; notice: NoticeItem }
  | { type: "mark_oldest_exiting" }
  | { type: "remove"; id: string };

export interface CompactResultInfo {
  reason: "manual" | "threshold" | "overflow" | "auto" | string;
  tokensBefore: number;
  estimatedTokensAfter: number;
}

export interface SlashCommandInfo {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
  sourceInfo?: {
    path: string;
    source: string;
    scope: "user" | "project" | "temporary";
    origin: "package" | "top-level";
    baseDir?: string;
  };
}

export type BuiltinSlashCommandResult =
  | { handled: false }
  | { handled: true; message?: string; error?: string; action?: "openSessionStats" };

export interface UseAgentSessionOptions {
  viewVisible?: boolean;
  workflowEnabled?: boolean;
  workflowReady?: boolean;
  session: SessionInfo | null;
  initialRunning?: boolean;
  newSessionCwd: string | null;
  newSessionInitialModel?: { provider: string; modelId: string } | null;
  newSessionInitialSystemPromptSelection?: SystemPromptSelection | null;
  newSessionInitialPermissionMode?: PermissionMode;
  onAgentEnd?: (sessionId: string) => void;
  onPromptStarted?: (sessionId: string, runId: string, timestamp: number) => void;
  onSessionCreated?: (session: SessionInfo) => void;
  onSessionForked?: (newSessionId: string) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void) => void;
  onSystemPromptChange?: (prompt: string | null) => void;
  onSessionStatsPanelOpen?: () => void;
}

function selectionFromSystemPromptBinding(binding: SessionSystemPromptBinding | null): SystemPromptSelection {
  if (!binding || binding.source === "default" || !binding.templateId) return { mode: "default" };
  return { mode: "template", templateId: binding.templateId };
}

export type ThinkingLevelOption = "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

const PROGRAMMATIC_SCROLL_IGNORE_MS = 700;
const USER_SCROLL_INTENT_MS = 1200;
const PROMPT_SETTLE_INITIAL_DELAY_MS = 800;
const PROMPT_SETTLE_POLL_MS = 600;
const PROMPT_SETTLE_MAX_MS = 20_000;
const AGENT_STATE_RECONCILE_MS = 15_000;
const CONTEXT_USAGE_REFRESH_MS = 1_500;
const BASH_STATE_RECONCILE_MS = 1_000;
const MAX_NOTICES = 5;
const NOTICE_VISIBLE_MS = 5000;
const NOTICE_EXIT_ANIMATION_MS = 180;
const MODEL_ERROR_VISIBLE_MS = 20_000;
const COMPACT_ERROR_VISIBLE_MS = 12_000;

function createNoticeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function markOldestNoticeExiting(notices: NoticeItem[]): NoticeItem[] {
  const index = notices.findIndex((notice) => !notice.exiting);
  if (index === -1) return notices;
  return notices.map((notice, i) => (
    i === index ? { ...notice, exiting: true } : notice
  ));
}

function fillPendingNotices(visible: NoticeItem[], pending: NoticeItem[]): NoticeState {
  let nextVisible = visible;
  let nextPending = pending;
  while (nextPending.length > 0 && nextVisible.length < MAX_NOTICES) {
    const [next, ...rest] = nextPending;
    nextVisible = [...nextVisible, next];
    nextPending = rest;
  }
  if (nextPending.length > 0 && !nextVisible.some((notice) => notice.exiting)) {
    nextVisible = markOldestNoticeExiting(nextVisible);
  }
  return { visible: nextVisible, pending: nextPending };
}

function noticeReducer(state: NoticeState, action: NoticeAction): NoticeState {
  switch (action.type) {
    case "add": {
      if ([...state.visible, ...state.pending].some(notice => notice.id === action.notice.id)) return state;
      if (state.visible.some((notice) => notice.exiting) || state.visible.length >= MAX_NOTICES) {
        return {
          visible: state.visible.some((notice) => notice.exiting)
            ? state.visible
            : markOldestNoticeExiting(state.visible),
          pending: [...state.pending, action.notice],
        };
      }
      return { ...state, visible: [...state.visible, action.notice] };
    }
    case "mark_oldest_exiting":
      return { ...state, visible: markOldestNoticeExiting(state.visible) };
    case "remove": {
      const visible = state.visible.filter((notice) => notice.id !== action.id);
      return fillPendingNotices(visible, state.pending.filter(notice => notice.id !== action.id));
    }
    default:
      return state;
  }
}

function extractMessageText(message: Partial<AgentMessage>): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      block && typeof block === "object"
        && (block as { type?: string }).type === "text"
        && typeof (block as { text?: unknown }).text === "string"
        ? (block as { text: string }).text
        : "")
    .filter(Boolean)
    .join("\n");
}

function imageSignature(block: unknown): string {
  if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "image") return "";
  const source = (block as { source?: unknown }).source;
  if (source && typeof source === "object") {
    const src = source as { type?: unknown; media_type?: unknown; data?: unknown; url?: unknown };
    return [
      src.type === "url" ? "url" : "base64",
      typeof src.media_type === "string" ? src.media_type : "",
      typeof src.data === "string" ? src.data : "",
      typeof src.url === "string" ? src.url : "",
    ].join(":");
  }
  const flat = block as { data?: unknown; mimeType?: unknown };
  return [
    "base64",
    typeof flat.mimeType === "string" ? flat.mimeType : "",
    typeof flat.data === "string" ? flat.data : "",
    "",
  ].join(":");
}

function userMessageKey(message: Partial<AgentMessage>): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return JSON.stringify({ text: content, images: [] });
  if (!Array.isArray(content)) return JSON.stringify({ text: "", images: [] });
  return JSON.stringify({
    text: extractMessageText(message),
    images: content.map(imageSignature).filter(Boolean),
  });
}

function readCompactResult(result: unknown, reason: string): CompactResultInfo | null {
  if (!result || typeof result !== "object") return null;
  const r = result as CompactCommandResult;
  if (typeof r.tokensBefore !== "number" || typeof r.estimatedTokensAfter !== "number") return null;
  return { reason, tokensBefore: r.tokensBefore, estimatedTokensAfter: r.estimatedTokensAfter };
}

export interface ChatInputHandle {
  insertText: (text: string, options?: { focus?: boolean }) => void;
  insertIfEmpty: (content: string) => void;
  prependText: (text: string, retryOfPromptIds?: string[]) => void;
  addImages: (files: File[]) => void;
  restoreFailedPrompt: (text: string, files?: AttachedFile[], images?: AttachedImage[]) => void;
}

export interface AttachedImage {
  data: string;
  mimeType: string;
  previewUrl: string;
}

export type { AttachedFile } from "@/lib/file-attachments";
import { type AttachedFile } from "@/lib/file-attachments";

function userMessageHasPromptMaterialMarker(message: AgentMessage): boolean {
  if (message.role !== "user") return false;
  if (isPromptMaterialRuntimeMessage(message.content)) return true;
  return Array.isArray(message.content) && message.content.some((block) => (
    block.type === "text" && isPromptMaterialRuntimeMessage(block.text)
  ));
}

async function sessionResponseError(response: Response): Promise<Error> {
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  const detail = typeof body?.error === "string" && body.error.trim() ? `: ${body.error}` : "";
  return new Error(`HTTP ${response.status}${detail}`);
}

async function uploadPromptMaterialFiles(files: AttachedFile[]): Promise<PromptMaterialReference[]> {
  if (!files.length) return [];
  const response = await fetch("/api/prompt-materials", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      materials: files.map((file) => ({ name: file.name, content: file.text ?? "" })),
    }),
  });
  const body = await response.json().catch(() => ({})) as {
    materials?: Array<{ id?: unknown }>;
    error?: unknown;
  };
  if (!response.ok || !Array.isArray(body.materials)) {
    throw new Error(typeof body.error === "string" ? body.error : `HTTP ${response.status}`);
  }
  const references = body.materials
    .filter((material): material is { id: string } => typeof material.id === "string")
    .map(({ id }) => ({ id }));
  if (references.length !== files.length) throw new Error("Prompt material upload returned an incomplete result.");
  return references;
}

type SelectedModel = { provider: string; modelId: string };
type ModelEntry = ModelCatalogEntry;

type SlashCommandsResponse = {
  commands?: SlashCommandInfo[];
  catalog?: ChatCommandCatalog;
};

export function useAgentSession(opts: UseAgentSessionOptions) {
  const [commandConversationKey] = useState(() => crypto.randomUUID());
  const { t, locale } = useI18n();
  const translateRef = useRef(t);
  translateRef.current = t;
  const {
    viewVisible = true,
    workflowEnabled = true,
    workflowReady = true,
    session, newSessionCwd, newSessionInitialModel, newSessionInitialSystemPromptSelection, onAgentEnd, onPromptStarted, onSessionCreated, onSessionForked,
    modelsRefreshKey, onBranchDataChange, onSystemPromptChange, onSessionStatsPanelOpen,
  } = opts;

  const isNew = session === null && newSessionCwd !== null;
  const { enabled: liveOutputAutoScrollEnabled } = useLiveOutputAutoScrollPreference();

  // Preserve the last visible turn while the selected session catches up.
  const [initialSessionView] = useState(() => session ? peekSessionSwitchView(session.id) : undefined);
  const [initialSessionData] = useState<SessionData | null>(() => (
    initialSessionView ? initialSessionView.data : session ? peekSessionHistory(session) : null
  ));
  const initiallyRunning = Boolean(opts.initialRunning || initialSessionView?.streamingMessage);

  const [data, setData] = useState<SessionData | null>(initialSessionData);
  const [loading, setLoading] = useState(Boolean(session) && initialSessionData === null);
  const [sessionHydrating, setSessionHydrating] = useState(Boolean(session));
  const [error, setError] = useState<string | null>(null);
  const [sessionLoadAttempt, setSessionLoadAttempt] = useState(0);
  const retrySessionLoad = useCallback(() => {
    if (session) {
      invalidatePrefetchedSession(session.id);
      setLoading(true);
      setSessionHydrating(true);
    }
    setError(null);
    setSessionLoadAttempt(attempt => attempt + 1);
  }, [session]);
  const [activeLeafId, setActiveLeafId] = useState<string | null>(initialSessionData?.leafId ?? null);
  const [messages, setMessages] = useState<AgentMessage[]>(initialSessionView?.messages ?? initialSessionData?.context.messages ?? []);
  const [deletingMessage, setDeletingMessage] = useState(false);
  const messageMutationRef = useRef(false);
  const historyRevisionRef = useRef(0);
  const liveHistoryRevisionRef = useRef(0);
  const editedBranchRef = useRef<{ sid: string; target: string; previousLeaf: string | null } | null>(null);
  const [entryIds, setEntryIds] = useState<string[]>(initialSessionView?.entryIds ?? initialSessionData?.context.entryIds ?? []);
  const [modelChanges, setModelChanges] = useState<ModelChangeNotice[]>(initialSessionData?.context.modelChanges ?? []);
  const [streamState, dispatch] = useReducer(streamReducer, {
    isStreaming: initiallyRunning, streamingMessage: initialSessionView?.streamingMessage ?? null,
  });
  const [agentRunning, setAgentRunning] = useState(initiallyRunning);
  const [replyHistorySettling, setReplyHistorySettling] = useState(false);
  const [liveOutputFollowPaused, setLiveOutputFollowPaused] = useState(false);
  const [bashRunning, setBashRunning] = useState(false);
  const [pendingBash, setPendingBash] = useState<{ command: string; excludeFromContext: boolean; output?: string } | null>(null);
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  const [modelList, setModelList] = useState<ModelEntry[]>([]);
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelThinkingLevels, setModelThinkingLevels] = useState<Record<string, string[]>>({});
  const [modelThinkingLevelMaps, setModelThinkingLevelMaps] = useState<Record<string, Record<string, string | null>>>({});
  const [newSessionModel, setNewSessionModel] = useState<SelectedModel | null>(() => newSessionInitialModel ?? null);
  const [newSessionDefaultModel, setNewSessionDefaultModel] = useState<SelectedModel | null>(null);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevelOption>("auto");
  const [retryInfo, setRetryInfo] = useState<RetryInfo | null>(null);
  const [contextUsage, setContextUsage] = useState<ContextUsage | null>(null);
  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [systemPromptBinding, setSystemPromptBinding] = useState<SessionSystemPromptBinding | null>(initialSessionData?.systemPromptBinding ?? null);
  const [systemPromptSelection, setSystemPromptSelection] = useState<SystemPromptSelection>(() => (
    newSessionInitialSystemPromptSelection ?? selectionFromSystemPromptBinding(initialSessionData?.systemPromptBinding ?? null)
  ));
  const [systemPromptSaving, setSystemPromptSaving] = useState(false);
  const [forkingEntryId, setForkingEntryId] = useState<string | null>(null);
  const [currentModelOverride, setCurrentModelOverride] = useState<{ provider: string; modelId: string } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [isCompacting, setIsCompacting] = useState(false);
  const [compactionStartedAt, setCompactionStartedAt] = useState<number | null>(null);
  const manualCompactionPendingRef = useRef(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactResult, setCompactResult] = useState<CompactResultInfo | null>(null);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(null);
  const [statusClock, setStatusClock] = useState<RunStatusClock | null>(null);
  const [runInterruption, setRunInterruption] = useState<RunInterruptionInfo | null>(null);
  const failedPromptErrorsRef = useRef<Map<string, { sendError: string; sendErrorCode?: string; sendErrorDetails?: Record<string, unknown> }>>(new Map());
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [slashCommandsLoading, setSlashCommandsLoading] = useState(false);
  const [slashCommandsError, setSlashCommandsError] = useState<string | null>(null);
  const [commandCatalog, setCommandCatalog] = useState(() => createChatCommandCatalog([]));
  const commandCatalogRef = useRef(commandCatalog);
  const commandCatalogErrorRef = useRef<string | null>(null);
  const commandCatalogLoadRef = useRef(0);
  const commandCatalogScope = session?.id ?? `new:${newSessionCwd}`;
  useEffect(() => {
    commandCatalogLoadRef.current++;
    const catalog = createChatCommandCatalog([]);
    commandCatalogRef.current = catalog;
    commandCatalogErrorRef.current = null;
    setCommandCatalog(catalog);
    setSlashCommands([]);
    setSlashCommandsError(null);
    setSlashCommandsLoading(false);
    setRunInterruption(null);
    failedPromptErrorsRef.current.clear();
  }, [commandCatalogScope]);
  const [noticeState, dispatchNotice] = useReducer(noticeReducer, { visible: [], pending: [] });
  const [sessionStatsOverride, setSessionStatsOverride] = useState<SessionStatsInfo | null>(initialSessionData?.stats ?? null);
  const statsRefreshSequence = useRef(0);
  const [nestedCallsStore] = useState(() => new NestedToolCallsStore());
  useEffect(() => () => nestedCallsStore.reset(), [nestedCallsStore]);
  const { dialog: extensionDialog, setDialog: setExtensionDialog, receiveDialog } = useExtensionDialog();
  const [extensionCustomUi, setExtensionCustomUi] = useState<ExtensionUiCustomRequest | null>(null);
  const [extensionStatuses, setExtensionStatuses] = useState<ExtensionStatusItem[]>([]);
  const [extensionWidgets, setExtensionWidgets] = useState<ExtensionWidgetItem[]>([]);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessages>({ steering: [], followUp: [] });
  const [liveWorkflowSnapshot, setLiveWorkflowSnapshot] = useState<WorkflowSnapshot | null>(null);
  const [liveWorkflowCorrupt, setLiveWorkflowCorrupt] = useState(false);
  const [chatStateBundle, setChatStateBundle] = useState<ChatStateBundle<AgentStateResponse> | null>(null);
  const [capabilities, setCapabilities] = useState<SessionCapabilitiesState>(() => createDefaultSessionCapabilitiesState());
  const [capabilitiesSaving, setCapabilitiesSaving] = useState(false);

  const eventSourceRef = useRef<EventSource | null>(null);
  const eventHandshakeRef = useRef<{ sid: string; source: EventSource; ready: Promise<EventStreamConnectionResult> } | null>(null);
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  useRetainSessionSwitchView(sessionIdRef, { data, leafId: activeLeafId, messages, entryIds, streamingMessage: streamState.streamingMessage }, session?.id);
  const applyInlineWorkflow = useCallback((
    sid: string,
    snapshot?: WorkflowSnapshot | null,
    status?: WorkflowStateStatus,
  ) => {
    if (sessionIdRef.current !== sid) return;
    if (status === "corrupt") {
      clearWorkflowSnapshotCache(sid);
      setLiveWorkflowSnapshot(null);
      setLiveWorkflowCorrupt(true);
      return;
    }
    if (snapshot && snapshot.sessionId === sid) {
      setLiveWorkflowCorrupt(false);
      setLiveWorkflowSnapshot((current) => mergeWorkflowSnapshot(current, snapshot, sid));
    }
  }, []);
  // Navigation tears down observation, not an already submitted message.
  const viewMountedRef = useRef(true);
  const [toolReviews, setToolReviews] = useState<ToolReviewRecord[]>([]);
  const toolReviewsSessionRef = useRef<string | null>(session?.id ?? null);
  const acceptToolReviews = useCallback((incoming: ToolReviewRecord[]) => {
    setToolReviews(current => {
      const records = new Map(current.map(record => [record.id, record]));
      for (const record of incoming) if (record.sessionId === sessionIdRef.current && (!records.has(record.id) || records.get(record.id)!.updatedAt <= record.updatedAt)) records.set(record.id, record);
      return [...records.values()].sort((a, b) => a.startedAt - b.startedAt).slice(-100);
    });
  }, []);
  useEffect(() => {
    const sid = session?.id ?? null;
    if (toolReviewsSessionRef.current !== sid) {
      toolReviewsSessionRef.current = sid;
      setToolReviews([]);
    }
    if (!sid || sessionHydrating || (!agentRunning && !bashRunning)) return;
    const controller = new AbortController();
    const refresh = () => {
      void fetch(`/api/sessions/${encodeURIComponent(sid)}/tool-reviews`, { signal: controller.signal }).then(response => response.ok ? response.json() : null).then(data => {
        if (!controller.signal.aborted && Array.isArray(data?.reviews)) acceptToolReviews(data.reviews);
      }).catch(() => undefined);
    };
    const refreshVisible = () => { if (document.visibilityState !== "hidden") refresh(); };
    const timer = window.setInterval(refreshVisible, 5000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => { controller.abort(); window.clearInterval(timer); document.removeEventListener("visibilitychange", refreshVisible); };
  }, [session?.id, sessionHydrating, agentRunning, bashRunning, acceptToolReviews]);
  const [toolPermission, setToolPermission] = useState<ToolPermissionState | null>(() => opts.newSessionInitialPermissionMode
    ? { mode: opts.newSessionInitialPermissionMode, revision: 0 } : null);
  const acceptToolPermission = useCallback((next: ToolPermissionState) => {
    setToolPermission(current => !current || next.revision >= current.revision ? next : current);
  }, []);
  const permissionReady = toolPermission !== null;
  const [permissionSaving, setPermissionSaving] = useState(false);
  const permissionSavingRef = useRef(false);
  const permissionReadGeneration = useRef(0);
  const permissionOverrideRef = useRef<PermissionMode | undefined>(opts.newSessionInitialPermissionMode);
  const permissionOwnerRef = useRef<string | null>(session?.id ?? null);
  useEffect(() => {
    let disposed = false;
    if (session?.id && permissionOwnerRef.current !== session.id) {
      permissionOwnerRef.current = session.id;
      permissionOverrideRef.current = undefined;
      setToolPermission(null);
    }
    if (session?.id && sessionHydrating) return;
    const refresh = async () => {
      const sid = session?.id ?? sessionIdRef.current;
      const generation = ++permissionReadGeneration.current;
      try {
        const res = await fetch(sid ? `/api/sessions/${encodeURIComponent(sid)}/permissions` : "/api/tool-permissions");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const value = await res.json();
        if (!isPermissionMode(value.mode)) throw new Error("Invalid permission state");
        if (!disposed && generation === permissionReadGeneration.current && !permissionSavingRef.current && sid === sessionIdRef.current && (sid || !permissionOverrideRef.current)) {
          acceptToolPermission({ ...value, revision: value.revision ?? 0 });
        }
      } catch { /* Keep the control disabled until authoritative state is available. */ }
    };
    if (!session?.id || !permissionReady) void refresh();
    const retry = session?.id && !permissionReady ? window.setInterval(refresh, 5_000) : null;
    window.addEventListener("focus", refresh);
    window.addEventListener(DEFAULT_TOOL_PERMISSION_CHANGED, refresh);
    return () => {
      disposed = true;
      if (retry !== null) window.clearInterval(retry);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(DEFAULT_TOOL_PERMISSION_CHANGED, refresh);
    };
  }, [session?.id, sessionHydrating, newSessionCwd, acceptToolPermission, permissionReady]);

  const agentRunningRef = useRef(initiallyRunning);
  const [backgroundSubagents, setBackgroundSubagents] = useState(false);
  const backgroundSubagentsRef = useRef(backgroundSubagents);
  const reconciliationRef = useRef<{ sid: string; runId: number; controller: AbortController } | null>(null);
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (!agentRunningRef.current && sessionIdRef.current && detail?.ids?.includes(sessionIdRef.current) && typeof detail.provider === "string" && typeof detail.modelId === "string") setCurrentModelOverride({ provider: detail.provider, modelId: detail.modelId });
    };
    window.addEventListener("piora:project-model-changed", receive);
    return () => window.removeEventListener("piora:project-model-changed", receive);
  }, []);
  const bashRunningRef = useRef(false);
  const bashRecoveryIdRef = useRef(0);
  const handleAgentEventRef = useRef<((event: AgentEvent) => void) | null>(null);
  const applyConnectedStateRef = useRef<((sid: string, state?: AgentStateResponse) => void) | null>(null);
  const sharedCommandStream = useMemo(() => createSharedCommandStreamChannel(), []);
  const initialScrollDoneRef = useRef(false);
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const completionScrollAllowedRef = useRef(true);
  const liveOutputFollowRef = useRef(true);
  const executeBashRef = useRef<(command: string, excludeFromContext: boolean, workflow?: WorkflowPromptOptions) => Promise<void> | undefined>(undefined);
  const userScrollIntentUntilRef = useRef(0);
  const touchScrollYRef = useRef<number | null>(null);
  const ignoreProgrammaticScrollUntilRef = useRef(0);
  const liveTailPinnedScrollTopRef = useRef<number | null>(null);
  const disclosurePausedFollowRef = useRef(false);
  const initialBottomPinCleanupRef = useRef<(() => void) | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lastScrollUpdateRef = useRef<{ count: number; running: boolean; autoScroll: boolean } | null>(null);
  const ensuringNewSessionRef = useRef<Promise<string | null> | null>(null);
  const newSessionPromotedRef = useRef(false);
  const newSessionModelOverrideRef = useRef<SelectedModel | null>(newSessionInitialModel ?? null);
  const systemPromptSelectionRef = useRef<SystemPromptSelection>(
    newSessionInitialSystemPromptSelection ?? selectionFromSystemPromptBinding(initialSessionData?.systemPromptBinding ?? null),
  );
  const systemPromptSavingRef = useRef(false);
  const thinkingLevelOverrideRef = useRef<Exclude<ThinkingLevelOption, "auto"> | null>(null);
  const promptRunIdRef = useRef(0);
  const promptErrorNoticesRef = useRef(new PromptErrorNotices());
  const cancelledPromptRunIdRef = useRef<number | null>(null);
  const preparingPromptRunIdRef = useRef<number | null>(null);
  const promptSubmissionRef = useRef<PromptSubmission | null>(null);
  const cancelPreparedPromptRef = useRef<(() => void) | null>(null);
  const abortRequestRunIdRef = useRef<number | null>(null);

  useEffect(() => {
    // Reconciliation can restore the failed reply without a message_end event.
    // Match the durable prompt identity so an older, identical failure cannot
    // suppress the error for a newly admitted request.
    const submission = promptSubmissionRef.current;
    if (!submission || submission.runId !== promptRunIdRef.current || submission.sid !== sessionIdRef.current) return;
    const start = messages.findIndex(message => message.role === "user" && message.clientPromptId === submission.idempotencyKey);
    if (start < 0) return;
    for (const message of messages.slice(start + 1)) {
      if (message.role === "user") break;
      if (message.role !== "assistant" || message.stopReason !== "error") continue;
      const notice = promptErrorNoticesRef.current.record(`${submission.sid}:${submission.runId}`, getAssistantErrorMessage(message)!, "history");
      dispatchNotice({ type: "remove", id: notice.id });
    }
  }, [messages]);

  const phaseEventRevisionRef = useRef(0);
  const serverPromptRef = useRef<{ sid: string; id: string } | null>(null);
  /** Last time the active run produced visible progress (stream, tool output, results). */
  const activityClockRef = useRef<number>(Date.now());
  const restoreStatusClock = useCallback((state: AgentStateResponse) => {
    if (state.activePromptRunId && sessionIdRef.current) serverPromptRef.current = { sid: sessionIdRef.current, id: state.activePromptRunId };
    setStatusClock({
      runStartedAt: state.runStartedAt ?? null,
      phaseKind: state.statusPhaseKind ?? null,
      phaseStartedAt: state.statusPhaseStartedAt ?? null,
      lastProgressAt: state.lastProgressAt ?? null,
    });
    if (typeof state.lastProgressAt === "number") activityClockRef.current = state.lastProgressAt;
  }, []);
  const promptSettlementByRunRef = useRef(new Map<number, Promise<void>>());
  const promptSettlementPollByRunRef = useRef(new Map<number, Promise<void>>());
  const sessionLoadAbortRef = useRef<AbortController | null>(null);
  const optimisticUserMessageKeyRef = useRef<string | null>(null);
  const suppressCompletionNotificationRef = useRef(false);
  const lastContextUsageRefreshAtRef = useRef(0);
  const capabilitySelectionDirtyRef = useRef(false);
  const capabilitiesRef = useRef(capabilities);
  capabilitiesRef.current = capabilities;

  const currentModel = currentModelOverride ?? data?.context.model ?? pendingModel ?? null;
  const displayModel = isNew ? (newSessionModel ?? newSessionDefaultModel) : currentModel;
  const estimatedContextUsage = useMemo(() => {
    if (!displayModel) return null;
    // A missing window stays 0 and the estimate is skipped. Do not substitute a
    // hidden size here; legacy resolution is documented in lib/model-limits.ts.
    const contextWindow = modelList.find((entry) => (
      entry.provider === displayModel.provider && entry.id === displayModel.modelId
    ))?.contextWindow ?? 0;
    return estimateProjectedSessionContextUsage(messages, contextWindow, entryIds, data?.contextUsageSeed, data?.context.entryIds.at(-1));
  }, [data?.contextUsageSeed, data?.context.entryIds, displayModel, entryIds, messages, modelList]);
  const effectiveContextUsage = useMemo(() => {
    return mergeContextUsageWithEstimate(contextUsage, estimatedContextUsage);
  }, [contextUsage, estimatedContextUsage]);

  const sessionStats = useMemo(() => {
    if (!sessionStatsOverride || sessionStatsOverride.sessionId !== sessionIdRef.current) return null;
    return { ...sessionStatsOverride, ...(effectiveContextUsage ? { contextUsage: effectiveContextUsage } : {}) };
  }, [sessionStatsOverride, effectiveContextUsage]);

  const loadSession = useCallback(async (
    sid: string,
    showLoading = false,
    includeState = false,
    initialSession: Pick<SessionInfo, "id" | "modified"> | null = null,
    observeInitialRuntime?: (state: ChatRuntimeResponse) => void,
  ) => {
    sessionLoadAbortRef.current?.abort();
    if (!initialSession) invalidatePrefetchedSession(sid);
    const controller = new AbortController();
    sessionLoadAbortRef.current = controller;
    const statsSequence = ++statsRefreshSequence.current;
    const runId = promptRunIdRef.current;
    let messagesLoaded = false;
    let timedOut = false;
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    });
    const wait = <T,>(value: T | PromiseLike<T>): Promise<T> => Promise.race([Promise.resolve(value), aborted]);
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
      cancelPendingSessionPrefetch(sid);
    }, 30_000);
    const restorePromptBinding = (binding: SessionSystemPromptBinding | null) => {
      setSystemPromptBinding(binding);
      const restored = selectionFromSystemPromptBinding(binding);
      systemPromptSelectionRef.current = restored;
      setSystemPromptSelection(restored);
    };
    const applyRuntimeState = (response: ChatRuntimeResponse) => {
      const liveState = response.state;
      applyInlineWorkflow(sid, response.workflowSnapshot, response.workflowStateStatus);
      if (response.toolReviews) acceptToolReviews(response.toolReviews);
      if (!permissionSavingRef.current && response.toolPermission) acceptToolPermission(response.toolPermission);
      if (!liveState) {
        if (!response.running) setQueuedMessages({ steering: [], followUp: [] });
        return;
      }
      if (liveState.subagentsRunning) {
        backgroundSubagentsRef.current = true;
        setBackgroundSubagents(true);
      }
      if (liveState.stats && statsSequence === statsRefreshSequence.current) setSessionStatsOverride(liveState.stats);
      if (liveState.contextUsage !== undefined && statsSequence === statsRefreshSequence.current) setContextUsage(liveState.contextUsage ?? null);
      if (liveState.systemPrompt !== undefined) setSystemPrompt(liveState.systemPrompt ?? null);
      if (liveState.systemPromptBinding !== undefined) restorePromptBinding(liveState.systemPromptBinding);
      if (liveState.thinkingLevel !== undefined) setThinkingLevel((liveState.thinkingLevel as ThinkingLevelOption) ?? "auto");
      if (liveState.extensionStatuses !== undefined) setExtensionStatuses(liveState.extensionStatuses ?? []);
      if (liveState.extensionWidgets !== undefined) setExtensionWidgets(liveState.extensionWidgets ?? []);
      if (liveState.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(liveState.queuedMessages));
      if (liveState.capabilities !== undefined) setCapabilities(liveState.capabilities);
      if (!permissionSavingRef.current && !response.toolPermission && liveState.toolPermission) acceptToolPermission(liveState.toolPermission);
      if (liveState.lastRunInterruption) setRunInterruption(liveState.lastRunInterruption);
    };
    try {
      if (showLoading) setLoading(true);
      // A running session can resume its stream as soon as state is known.
      const initialRuntime: { response?: ChatRuntimeResponse } = {};
      const cached = initialSession && peekSessionHistory(initialSession);
      const stateRequest = includeState ? (async () => {
        const bundle = await fetchChatStateBundle<AgentStateResponse>(
          sid, cached ? chatTimingPromptIds(cached.context.messages) : undefined,
          AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        ).catch(() => null);
        const response = bundle ?? await fetchChatStateFallback<AgentStateResponse>(sid, controller.signal);
        if (initialSession && response && !controller.signal.aborted && sessionIdRef.current === sid && promptRunIdRef.current === runId) {
          initialRuntime.response = response;
          setChatStateBundle(bundle);
          applyRuntimeState(response);
          observeInitialRuntime?.(response);
        }
        return { bundle, response };
      })() : null;
      let historyRevision = liveHistoryRevisionRef.current;
      let history = initialSession
        ? await wait(takePrefetchedSession(initialSession, { revalidate: agentRunningRef.current })) : null;
      let d: SessionData;
      let recovered: Awaited<ReturnType<typeof restoreChatHistory>>;
      for (;;) {
        if (controller.signal.aborted) return null;
        if (!history) {
          const res = await wait(fetch(chatHistoryUrl(sid), { signal: controller.signal }));
          if (res.status === 404) {
            forgetSessionHistory(sid);
            const recovered = mergePendingPrompts([], [], await wait(readPendingPrompts(sid)));
            if (controller.signal.aborted || sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return null;
            setModelChanges([]);
            setData(null);
            setActiveLeafId(null);
            setMessages(recovered.messages);
            setEntryIds(recovered.entryIds);
            if (initialSession) setError(recovered.messages.length ? null : translateRef.current("chat.sessionSwitchFailed"));
            return null;
          }
          if (!res.ok) throw await sessionResponseError(res);
          history = await wait(readChatHistorySnapshot(res, controller.signal));
        }
        if (controller.signal.aborted || sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return null;
        d = history.data;
        if (!isSessionChatHistory(d, sid)) throw new Error(translateRef.current("chat.sessionSwitchFailed"));
        const editedBranch = editedBranchRef.current;
        if (editedBranch?.sid === sid && d.leafId === editedBranch.previousLeaf) {
          const response = await wait(fetch(chatHistoryUrl(sid, { leafId: editedBranch.target }), { signal: controller.signal }));
          if (!response.ok) throw await sessionResponseError(response);
          const branch = await wait(response.json());
          d = { ...d, ...branch, leafId: editedBranch.target };
        } else if (editedBranch?.sid === sid && editedBranchRef.current === editedBranch) {
          editedBranchRef.current = null;
        }
        recovered = await wait(restoreChatHistory(sid, d, controller.signal));
        if (controller.signal.aborted || sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return null;
        if (!initialSession || historyRevision === liveHistoryRevisionRef.current) break;
        // The response may predate a completed live message. Re-read the
        // authoritative transcript instead of replacing the newer rows.
        historyRevision = liveHistoryRevisionRef.current;
        history = null;
      }
      if (d === history.data) retainSessionHistory(sid, history);
      if (!initialSession) nestedCallsStore.reset();
      setData(d);
      if (!initialRuntime.response?.workflowStateStatus) applyInlineWorkflow(sid, d.workflowSnapshot, d.workflowStateStatus);
      setModelChanges(d.context.modelChanges ?? []);
      if (!initialRuntime.response?.state?.stats && statsSequence === statsRefreshSequence.current) setSessionStatsOverride(d.stats ?? null);
      setActiveLeafId(d.leafId);
      const preservedFailures = failedPromptErrorsRef.current;
      for (const confirmedId of recovered.confirmedIds) preservedFailures.delete(confirmedId);
      setMessages(preservedFailures.size ? recovered.messages.map((entry) => {
        if (entry.role !== "user" || !entry.clientPromptId) return entry;
        const failure = preservedFailures.get(entry.clientPromptId);
        if (!failure) return entry;
        return {
          ...entry,
          sendUnconfirmed: false,
          sendError: failure.sendError,
          ...(failure.sendErrorCode ? { sendErrorCode: failure.sendErrorCode } : {}),
          ...(failure.sendErrorDetails ? { sendErrorDetails: failure.sendErrorDetails } : {}),
        };
      }) : recovered.messages);
      setEntryIds(recovered.entryIds);
      const preview = initialSessionView?.streamingMessage;
      const previewTimestamp = preview?.timestamp;
      if (preview && previewTimestamp !== undefined && recovered.messages.some(message =>
        message.role === "assistant" && message.timestamp !== undefined && message.timestamp >= previewTimestamp
      )) dispatch({ type: "clear_preview", message: preview });
      void confirmPendingPrompts(recovered.confirmedIds).catch(console.error);
      if (initialRuntime.response?.state?.systemPromptBinding === undefined) restorePromptBinding(d.systemPromptBinding ?? null);
      if (!initialSession || !eventSourceRef.current) setCurrentModelOverride(null);
      setError(null);
      if (initialRuntime.response?.state?.thinkingLevel === undefined && d.context.thinkingLevel && d.context.thinkingLevel !== "off") {
        setThinkingLevel(d.context.thinkingLevel as ThinkingLevelOption);
      }

      messagesLoaded = true;
      if (sessionLoadAbortRef.current === controller) setLoading(false);
      if (!stateRequest) return null;

      try {
        const result = await wait(stateRequest);
        const agentState = result.response;
        if (!agentState) return null;
        if (controller.signal.aborted || sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return null;

        if (!initialSession) {
          setChatStateBundle(result.bundle);
          applyRuntimeState(agentState);
        }
        return agentState;
      } catch (e) {
        if (controller.signal.aborted) return null;
        console.error("Failed to load agent state:", e);
        return null;
      }
    } catch (e) {
      if (controller.signal.aborted) return null;
      setError(String(e));
      return null;
    } finally {
      clearTimeout(timeout);
      if (sessionLoadAbortRef.current === controller) {
        if (!messagesLoaded) controller.abort();
        sessionLoadAbortRef.current = null;
        if (timedOut && !messagesLoaded && sessionIdRef.current === sid && promptRunIdRef.current === runId) setError(translateRef.current("chat.loadSessionTimeout"));
        setLoading(false);
      }
    }
  }, [nestedCallsStore, acceptToolPermission, acceptToolReviews, applyInlineWorkflow, initialSessionView]);

  const loadContext = useCallback(async (sid: string, leafId: string | null) => {
    forgetSessionHistory(sid);
    const runId = promptRunIdRef.current;
    const revision = ++historyRevisionRef.current;
    try {
      const res = await fetch(chatHistoryUrl(sid, { leafId }));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json() as SessionData;
      const recovered = d.historyPage ? await restoreChatHistory(sid, d)
        : mergePendingPrompts(d.context.messages, d.context.entryIds ?? [], await readPendingPrompts(sid), d.persistedPromptIds);
      if (sessionIdRef.current !== sid || promptRunIdRef.current !== runId || historyRevisionRef.current !== revision) return;
      // An explicit historical position contains only its persisted ancestry.
      // Recovery copies stay stored and return in the normal conversation view.
      if (d.historyPage) setData(d);
      setMessages(leafId ? d.context.messages : recovered.messages);
      setEntryIds(leafId ? d.context.entryIds : recovered.entryIds);
      setModelChanges(d.context.modelChanges ?? []);
      void confirmPendingPrompts(recovered.confirmedIds).catch(console.error);
      return true;
    } catch (e) {
      console.error("Failed to load context:", e);
      return false;
    }
  }, []);

  const promoteNewSession = useCallback((messageCount = 0, firstMessage = "") => {
    const sid = sessionIdRef.current;
    if (!isNew || !newSessionCwd || !sid || newSessionPromotedRef.current) return;
    newSessionPromotedRef.current = true;
    if (!viewMountedRef.current) return;
    onSessionCreated?.({
      id: sid,
      path: "",
      cwd: newSessionCwd,
      name: undefined,
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
      messageCount,
      firstMessage,
      ...(isProjectlessChatCwd(newSessionCwd) ? { projectless: true } : {}),
    });
  }, [isNew, newSessionCwd, onSessionCreated]);

  const ensureNewSession = useCallback(async () => {
    if (sessionIdRef.current) return sessionIdRef.current;
    if (!isNew || !newSessionCwd) return sessionIdRef.current;
    if (ensuringNewSessionRef.current) return ensuringNewSessionRef.current;

    const promise = (async () => {
      // Only send explicit user overrides. The server resolves the current
      // enabledModels scope atomically with AgentSession construction.
      const selectedModel = newSessionModelOverrideRef.current;
      const selectedThinkingLevel = thinkingLevelOverrideRef.current;
      if (selectedModel) setPendingModel(selectedModel);
      const result = await createAgentSessionRequest({
        cwd: newSessionCwd,
        type: "ensure_session",
        ...(permissionOverrideRef.current ? { permissionMode: permissionOverrideRef.current } : {}),
        ...(capabilitySelectionDirtyRef.current ? {
          capabilitySelection: {
            preset: capabilitiesRef.current.policy.preset,
            enabledCapabilityIds: capabilitiesRef.current.policy.enabledCapabilityIds,
          },
        } : {}),
        ...(selectedModel ? { provider: selectedModel.provider, modelId: selectedModel.modelId } : {}),
        ...(selectedThinkingLevel
          ? { thinkingLevel: selectedThinkingLevel }
          : {}),
        systemPromptSelection: systemPromptSelectionRef.current,
      });
      const realId = result.sessionId;
      sessionIdRef.current = realId;
      permissionOwnerRef.current = realId;
      if (permissionOverrideRef.current && result.toolPermission?.mode !== permissionOverrideRef.current) {
        result.toolPermission = await sendAgentCommand<ToolPermissionState>(realId, { type: "set_tool_permission", mode: permissionOverrideRef.current });
      }
      if (result.toolPermission) acceptToolPermission(result.toolPermission);
      if (result.capabilities) setCapabilities(result.capabilities);
      if (result.model && newSessionModelOverrideRef.current === selectedModel) {
        setPendingModel(result.model);
        if (!selectedModel) setNewSessionDefaultModel(result.model);
      }
      if (
        result.thinkingLevel
        && thinkingLevelOverrideRef.current === selectedThinkingLevel
      ) {
        setThinkingLevel(result.thinkingLevel);
      }
      return realId;
    })();

    ensuringNewSessionRef.current = promise;
    try {
      return await promise;
    } finally {
      ensuringNewSessionRef.current = null;
    }
  }, [isNew, newSessionCwd, acceptToolPermission]);

  const loadSlashCommands = useCallback(async () => {
    const sequence = ++commandCatalogLoadRef.current;
    setSlashCommandsLoading(true);
    setSlashCommandsError(null);
    commandCatalogErrorRef.current = null;
    let sid: string | null = null;
    try {
      sid = sessionIdRef.current ?? await ensureNewSession();
      if (!sid) {
        return [] as SlashCommandInfo[];
      }
      const data = await sendAgentCommand<SlashCommandsResponse>(sid, { type: "get_commands" });
      if (sequence !== commandCatalogLoadRef.current || sessionIdRef.current !== sid) return [] as SlashCommandInfo[];
      const commands = data?.commands ?? [];
      const catalog = resolveSlashCommandCatalog(commands, data?.catalog);
      commandCatalogRef.current = catalog;
      setCommandCatalog(catalog);
      setSlashCommands(commands);
      return commands;
    } catch (e) {
      if (sequence !== commandCatalogLoadRef.current || (sid && sessionIdRef.current !== sid)) return [] as SlashCommandInfo[];
      console.error("Failed to load slash commands:", e);
      const message = e instanceof Error ? e.message : String(e);
      setSlashCommandsError(message);
      commandCatalogErrorRef.current = message;
      return [] as SlashCommandInfo[];
    } finally {
      if (sequence === commandCatalogLoadRef.current && (!sid || sessionIdRef.current === sid)) setSlashCommandsLoading(false);
    }
  }, [ensureNewSession]);

  const closeEvents = useCallback((force = false, reason: EventStreamCloseReason = "manual") => {
    if (!force && backgroundSubagentsRef.current) return;
    const current = eventSourceRef.current as ManagedEventSource | null;
    eventSourceRef.current = null;
    if (current?.closeWithReason) current.closeWithReason(reason);
    else current?.close();
  }, []);

  const connectEvents = useCallback(function connectEvents(
    sid: string,
  ): Promise<EventStreamConnectionResult> {
    const pending = eventHandshakeRef.current;
    if (pending && pending.sid === sid && pending.source === eventSourceRef.current
      && pending.source.readyState !== EventSource.CLOSED) return pending.ready;
    closeEvents(true, "replaced");
    const es = new EventSource(`/api/agent/${encodeURIComponent(sid)}/events?transport=delta&include=commands`) as ManagedEventSource;
    const nativeClose = es.close.bind(es);
    eventSourceRef.current = es;
    sharedCommandStream.activate(sid, es);
    const decodeEvent = createAgentEventDecoder();

    const ready = new Promise<EventStreamConnectionResult>((resolve) => {
      let settled = false;
      const settle = (status: EventStreamConnectionStatus, reason?: EventStreamCloseReason) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (eventHandshakeRef.current?.source === es) eventHandshakeRef.current = null;
        resolve({ status, source: es, ...(reason ? { reason } : {}) });
      };
      const timeout = setTimeout(() => settle("timeout", "timeout"), EVENT_STREAM_CONNECT_TIMEOUT_MS);
      const closeWithReason = (reason: EventStreamCloseReason) => {
        nativeClose();
        sharedCommandStream.deactivate(sid, es);
        settle("closed", reason);
      };
      es.closeWithReason = closeWithReason;
      es.close = () => closeWithReason("manual");

      es.onmessage = (e) => {
        if (eventSourceRef.current !== es) return;
        try {
          const raw = JSON.parse(e.data) as AgentEvent & { payload?: unknown };
          if (raw?.type === "command_stream") {
            sharedCommandStream.emit(sid, raw.payload, es);
            return;
          }
          const event = decodeEvent(raw);
          if (!event) return;
          if (event.type === "connected") {
            applyConnectedStateRef.current?.(sid, event.state as AgentStateResponse | undefined);
            settle("connected");
          }
          handleAgentEventRef.current?.(event);
        } catch {
          // ignore
        }
      };
      es.onerror = () => {
        sharedCommandStream.emitError(sid, es);
        if (es.readyState === EventSource.CLOSED) {
          // Fatal error (404/500/content-type mismatch): browser won't
          // auto-reconnect. Settle the Promise and manually reconnect for
          // already-running sessions.
          sharedCommandStream.deactivate(sid, es);
          settle("closed", "transport_error");
          if (eventSourceRef.current === es && agentRunningRef.current) {
            eventSourceRef.current = null;
            setTimeout(() => {
              if (viewMountedRef.current && agentRunningRef.current && !eventSourceRef.current && sessionIdRef.current === sid) void connectEvents(sid);
            }, 1000);
          }
        }
        // Recoverable errors (CONNECTING): let EventSource auto-reconnect.
        // The timeout above resolves only to let callers decide whether this
        // connection must be ready before they continue.
      };
    });
    eventHandshakeRef.current = { sid, source: es, ready };
    return ready;
  }, [closeEvents, sharedCommandStream]);

  const ensureEventsConnected = useCallback(async (sid: string) => {
    const isReadyForSession = () => {
      const current = eventSourceRef.current;
      const pending = eventHandshakeRef.current;
      const baseUrl = `/api/agent/${encodeURIComponent(sid)}/events?transport=delta`;
      // Native OPEN may only mean the server sent its initial retry hint.
      return Boolean(
        current?.readyState === EventSource.OPEN
        && pending?.source !== current
        && (current.url.endsWith(baseUrl) || current.url.endsWith(`${baseUrl}&include=commands`)),
      );
    };
    if (isReadyForSession()) return;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const result = await connectEvents(sid);
      if (result.status === "connected" || result.source.readyState === EventSource.OPEN) return;
      if (eventSourceRef.current === result.source) eventSourceRef.current = null;
      result.source.close();
      const canRetry = attempt === 1
        && viewMountedRef.current
        && sessionIdRef.current === sid
        && shouldRetryEventStreamHandshake(result);
      logEventStreamHandshakeFailure({
        sid,
        status: result.status,
        reason: result.reason,
        readyState: result.source.readyState,
        attempt,
        willRetry: canRetry,
      });
      if (!canRetry) throw new EventStreamConnectionError(result.status, result.reason);
      if (result.reason === "transport_error" && EVENT_STREAM_RETRY_DELAY_MS > 0) {
        await delay(EVENT_STREAM_RETRY_DELAY_MS);
      }
      if (!viewMountedRef.current || sessionIdRef.current !== sid) {
        throw new EventStreamConnectionError(result.status, result.reason);
      }
      if (isReadyForSession()) return;
    }
  }, [connectEvents]);

  // A user-initiated tool outside a model turn also needs live approval events.
  const connectActionEvents = useCallback(async (sid: string) => {
    if (sessionIdRef.current !== sid) throw new Error("Session changed");
    const before = eventSourceRef.current;
    const generation = promptRunIdRef.current;
    await ensureEventsConnected(sid);
    const opened = eventSourceRef.current;
    if (sessionIdRef.current !== sid) throw new Error("Session changed");
    return () => {
      if (!before && opened && eventSourceRef.current === opened && generation === promptRunIdRef.current
        && !agentRunningRef.current && !bashRunningRef.current) closeEvents();
    };
  }, [ensureEventsConnected, closeEvents]);

  const respondToExtensionUi = useCallback(async (
    request: ExtensionUiDialogRequest,
    response: { value: string } | { confirmed: boolean } | { answers: Record<string, string[]> } | { cancelled: true },
  ) => {
    const sid = sessionIdRef.current;
    setExtensionDialog((current) => current?.id === request.id ? null : current);
    if (!sid) return;
    try {
      await sendAgentCommand(sid, {
        type: "extension_ui_response",
        id: request.id,
        ...response,
      });
    } catch (e) {
      console.error("Failed to send extension UI response:", e);
    }
  }, [setExtensionDialog]);

  const sendExtensionCustomInput = useCallback(async (request: ExtensionUiCustomRequest, data: string) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, {
        type: "extension_ui_input",
        id: request.id,
        data,
      });
    } catch (e) {
      console.error("Failed to send extension custom UI input:", e);
    }
  }, []);

  const addNotice = useCallback((notice: { id?: string; message: string; type?: NoticeType }) => {
    const message = notice.message.trim();
    if (!message) return;
    dispatchNotice({
      type: "add",
      notice: {
        id: notice.id ?? createNoticeId(),
        message,
        type: notice.type ?? "info",
      },
    });
  }, []);

  // Stop acknowledgement closes the stream before a stalled runtime's
  // deadline. Check once afterwards, scoped to the original conversation.
  useEffect(() => {
    const sid = session?.id;
    if (!sid || (agentPhase?.kind !== "stopping" && cancelledPromptRunIdRef.current !== promptRunIdRef.current)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/agent/${encodeURIComponent(sid)}?view=progress`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
        });
        if (response.ok && (await response.json()).backgroundCleanup && !controller.signal.aborted && sessionIdRef.current === sid) {
          addNotice({ id: "stop-background-cleanup", type: "info", message: translateRef.current("chat.stopBackgroundCleanup") });
        }
      } catch { /* A missed status check cannot invalidate the stop receipt. */ }
    }, 16_000);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [agentPhase?.kind, session?.id, addNotice]);

  const handleSystemPromptSelection = useCallback(async (selection: SystemPromptSelection): Promise<void> => {
    if (agentRunningRef.current || bashRunningRef.current || systemPromptSavingRef.current) return;
    const previousSelection = systemPromptSelectionRef.current;
    systemPromptSelectionRef.current = selection;
    setSystemPromptSelection(selection);
    const sid = sessionIdRef.current;
    if (!sid) return;

    systemPromptSavingRef.current = true;
    setSystemPromptSaving(true);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sid)}/system-prompt`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selection }),
      });
      const data = await response.json().catch(() => ({})) as {
        binding?: SessionSystemPromptBinding;
        selection?: SystemPromptSelection;
        systemPrompt?: string | null;
        error?: string;
      };
      if (!response.ok || data.error || !data.binding || !data.selection) {
        throw new Error(data.error ?? `HTTP ${response.status}`);
      }
      systemPromptSelectionRef.current = data.selection;
      setSystemPromptSelection(data.selection);
      setSystemPromptBinding(data.binding);
      if (data.systemPrompt !== undefined) setSystemPrompt(data.systemPrompt);
    } catch (selectionError) {
      systemPromptSelectionRef.current = previousSelection;
      setSystemPromptSelection(previousSelection);
      addNotice({
        type: "error",
        message: selectionError instanceof Error ? selectionError.message : String(selectionError),
      });
    } finally {
      systemPromptSavingRef.current = false;
      setSystemPromptSaving(false);
    }
  }, [addNotice]);

  const handleToolPermission = useCallback(async (mode: PermissionMode) => {
    if (permissionSavingRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid && !isNew) return;
    permissionSavingRef.current = true;
    ++permissionReadGeneration.current;
    setPermissionSaving(true);
    try {
      if (!sid) {
        const next = await saveDefaultToolPermission(mode);
        if (sessionIdRef.current === sid) {
          permissionOverrideRef.current = next.mode;
          setToolPermission(next);
        }
      } else {
        const next = await sendAgentCommand<ToolPermissionState>(sid, { type: "set_tool_permission", mode, rememberDefault: true });
        notifyDefaultToolPermissionChanged();
        if (sessionIdRef.current === sid) acceptToolPermission(next);
      }
    } catch (error) {
      addNotice({ type: "error", message: String(error) });
    } finally { permissionSavingRef.current = false; setPermissionSaving(false); }
  }, [addNotice, isNew, acceptToolPermission]);

  const handleCapabilitySelection = useCallback(async (selection: SessionCapabilitySelection): Promise<void> => {
    if (agentRunningRef.current || bashRunningRef.current) return;
    const sid = sessionIdRef.current;
    if (isNew && !sid) {
      capabilitySelectionDirtyRef.current = true;
      setCapabilities((current) => applySessionCapabilitySelectionToState(current, selection));
      return;
    }
    if (!sid) return;
    setCapabilitiesSaving(true);
    try {
      const current = capabilitiesRef.current;
      const next = await sendAgentCommand<SessionCapabilitiesState>(sid, {
        type: "set_capabilities",
        preset: selection.preset,
        ...(selection.enabledCapabilityIds ? { enabledCapabilityIds: selection.enabledCapabilityIds } : {}),
        expectedRevision: current.policy.revision,
      });
      setCapabilities(next);
    } catch (capabilityError) {
      addNotice({
        type: "error",
        message: capabilityError instanceof Error ? capabilityError.message : String(capabilityError),
      });
    } finally {
      setCapabilitiesSaving(false);
    }
  }, [addNotice, isNew]);

  const handleExtensionUiRequest = useCallback((request: ExtensionUiRequest) => {
    switch (request.method) {
      case "request_user_input":
      case "request_user_input_state":
      case "select":
      case "confirm":
      case "input":
      case "editor":
      case "close":
        receiveDialog(request);
        if (request.method === "close" && request.reason === "timeout") {
          addNotice({ id: `question-timeout-${request.id}`, message: t("userInput.expired"), type: "info" });
        }
        break;
      case "notify": {
        addNotice({
          id: request.id,
          message: request.message,
          type: request.notifyType ?? "info",
        });
        break;
      }
      case "setStatus":
        setExtensionStatuses((prev) => {
          const rest = prev.filter((item) => item.key !== request.statusKey);
          return request.statusText !== undefined
            ? [...rest, { key: request.statusKey, text: request.statusText }]
            : rest;
        });
        break;
      case "setWidget":
        setExtensionWidgets((prev) => {
          const rest = prev.filter((item) => item.key !== request.widgetKey);
          return request.widgetLines
            ? [...rest, {
                key: request.widgetKey,
                lines: request.widgetLines,
                placement: request.widgetPlacement ?? "aboveEditor",
              }]
            : rest;
        });
        break;
      case "setTitle":
        if (request.title) document.title = request.title;
        break;
      case "set_editor_text":
        opts.chatInputRef?.current?.insertText(request.text, { focus: false });
        break;
      case "custom":
        setExtensionCustomUi((current) => {
          if (request.closed) return current?.id === request.id ? null : current;
          return request;
        });
        break;
    }
  }, [addNotice, opts.chatInputRef, receiveDialog, t]);

  const isPromptCommandSettled = useCallback((commandId: string | null, command: Pick<DispatchReceipt, "commandId" | "status"> | null | undefined) => {
    return !commandId || (command?.commandId === commandId
      && ["completed", "failed", "cancelled", "expired", "interrupted"].includes(command.status));
  }, []);

  const finishPromptWithoutStream = useCallback((sid: string | null = sessionIdRef.current, runId = promptRunIdRef.current) => {
    // End the visible run synchronously. History/state hydration is not part
    // of cancellation and can stall independently of the model transport.
    if (promptRunIdRef.current !== runId) return Promise.resolve();
    const wasRunning = agentRunningRef.current;
    serverPromptRef.current = null;
    agentRunningRef.current = false;
    nestedCallsStore.finish();
    closeEvents();
    optimisticUserMessageKeyRef.current = null;
    if (wasRunning) {
      setAgentRunning(false);
      setAgentPhase(null);
      setRetryInfo(null);
      setIsCompacting(false);
      setCompactionStartedAt(null);
      setExtensionDialog(null);
      setExtensionCustomUi(null);
      dispatch({ type: "end" });
      const shouldNotify = !suppressCompletionNotificationRef.current;
      suppressCompletionNotificationRef.current = false;
      if (shouldNotify && sid) onAgentEnd?.(sid);
    }
    const existing = promptSettlementByRunRef.current.get(runId);
    if (existing) return existing;
    setReplyHistorySettling(true);
    const settlement = (async () => {
      // Bail out before loadSession too: a stale finish for a previous run
      // must not overwrite the messages of the run currently streaming.
      if (promptRunIdRef.current !== runId) return;
      if (sid) await loadSession(sid, false, true);
    })().finally(() => { if (promptRunIdRef.current === runId) setReplyHistorySettling(false); });
    promptSettlementByRunRef.current.set(runId, settlement);
    return settlement;
  }, [closeEvents, loadSession, nestedCallsStore, onAgentEnd, setExtensionDialog]);

  const waitForPromptSettlement = useCallback((sid: string, runId = promptRunIdRef.current) => {
    const existing = promptSettlementPollByRunRef.current.get(runId);
    if (existing) return existing;
    const polling = (async () => {
      await delay(PROMPT_SETTLE_INITIAL_DELAY_MS);
      const startedAt = Date.now();

      while (agentRunningRef.current && Date.now() - startedAt < PROMPT_SETTLE_MAX_MS) {
        if (promptRunIdRef.current !== runId) return;
        const submission = promptSubmissionRef.current;
        if (submission?.runId === runId && submission.pending) {
          await delay(PROMPT_SETTLE_POLL_MS);
          continue;
        }
        const commandId = submission?.runId === runId && submission.sid === sid ? submission.commandId : null;
        const commandQuery = "?view=progress" + (commandId ? `&promptCommandId=${encodeURIComponent(commandId)}` : "");
        try {
          const res = await fetch(`/api/agent/${encodeURIComponent(sid)}${commandQuery}`, { signal: AbortSignal.timeout(10_000) });
          if (res.ok) {
            const data = await res.json() as { running?: boolean; state?: AgentStateResponse; promptCommand?: Pick<DispatchReceipt, "commandId" | "status"> | null };
            if (promptRunIdRef.current !== runId) return;
            if (promptSubmissionRef.current !== submission || submission?.pending) continue;
            const state = data.state;
            // Model completion can precede asynchronous prompt cleanup and its
            // terminal event. The server runtime still owns that running span.
            if (isPromptCommandSettled(commandId, data.promptCommand)
              && (!data.running || !state || (!state.isStreaming && !state.isPromptRunning && !state.isCompacting && state.runtime !== "running" && state.runtime !== "stopping"))) {
              const settledInterruption = interruptionFromCommandState(data.promptCommand, state);
              if (settledInterruption) {
                suppressCompletionNotificationRef.current = true;
                setRunInterruption(settledInterruption);
              }
              await finishPromptWithoutStream(sid, runId);
              return;
            }
          }
        } catch {
          // SSE remains the primary completion path.
        }
        await delay(PROMPT_SETTLE_POLL_MS);
      }
    })().finally(() => {
      if (promptSettlementPollByRunRef.current.get(runId) === polling) {
        promptSettlementPollByRunRef.current.delete(runId);
      }
    });
    promptSettlementPollByRunRef.current.set(runId, polling);
    return polling;
  }, [finishPromptWithoutStream, isPromptCommandSettled]);

  const waitForBashSettlement = useCallback(async (sid: string) => {
    const recoveryId = bashRecoveryIdRef.current + 1;
    bashRecoveryIdRef.current = recoveryId;

    while (
      bashRunningRef.current
      && bashRecoveryIdRef.current === recoveryId
      && sessionIdRef.current === sid
    ) {
      await delay(BASH_STATE_RECONCILE_MS);
      try {
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}?view=progress`);
        if (!res.ok) continue;
        const data = await res.json() as { state?: AgentStateResponse };
        if (data.state?.isBashRunning) {
          restoreStatusClock(data.state);
          continue;
        }

        await loadSession(sid);
        if (bashRecoveryIdRef.current !== recoveryId || sessionIdRef.current !== sid) return;
        bashRunningRef.current = false;
        setBashRunning(false);
        setPendingBash(null);
        return;
      } catch {
        // Keep polling while the page is mounted; network recovery is transparent.
      }
    }
  }, [loadSession, restoreStatusClock]);

  const refreshContextUsage = useCallback(async (sid: string) => {
    const runId = promptRunIdRef.current;
    const sequence = ++statsRefreshSequence.current;
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sid)}`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok || sessionIdRef.current !== sid) return;
      const data = await res.json() as { state?: AgentStateResponse };
      if (sessionIdRef.current !== sid || promptRunIdRef.current !== runId || sequence !== statsRefreshSequence.current) return;
      if (data.state?.stats) setSessionStatsOverride(data.state.stats);
      if (data.state?.contextUsage !== undefined) {
        setContextUsage(data.state.contextUsage ?? null);
      }
    } catch {
      // The next message completion or reconciliation tick will retry.
    }
  }, []);

  // Reconcile client streaming state with the server. When SSE events are
  // missed (network drop, mobile tab backgrounded, half-open connection),
  // agent_end never arrives and the UI stays in streaming state forever.
  // If the server reports idle while we still think it's running, finish
  // through the same settlement path used by non-streaming prompts.
  const reconcileAgentState = useCallback(async (sid: string) => {
    if (!agentRunningRef.current) return;
    if (preparingPromptRunIdRef.current === promptRunIdRef.current) return;
    const runId = promptRunIdRef.current;
    const submission = promptSubmissionRef.current;
    if (submission?.runId === runId && submission.pending) return;
    const commandId = submission?.runId === runId && submission.sid === sid ? submission.commandId : null;
    const commandQuery = "?view=chat" + (commandId ? `&promptCommandId=${encodeURIComponent(commandId)}` : "");
    const pending = reconciliationRef.current;
    if (pending?.sid === sid && pending.runId === runId) return;
    // A slow old run must not block recovery of the newly selected run.
    pending?.controller.abort();
    const request = { sid, runId, controller: new AbortController() };
    reconciliationRef.current = request;
    const phaseRevision = phaseEventRevisionRef.current;
    const statsSequence = ++statsRefreshSequence.current;
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sid)}${commandQuery}`, { signal: AbortSignal.any([request.controller.signal, AbortSignal.timeout(10_000)]) });
      if (!res.ok) return;
      const data = await res.json() as { running?: boolean; state?: AgentStateResponse; promptCommand?: Pick<DispatchReceipt, "commandId" | "status"> | null };
      // A slow response can straddle a run boundary (previous run finished
      // and the user already started the next one while this request was in
      // flight) — everything in it is stale, drop it.
      if (request.controller.signal.aborted || sessionIdRef.current !== sid || promptRunIdRef.current !== runId || !agentRunningRef.current) return;
      if (promptSubmissionRef.current !== submission || submission?.pending) return;
      const state = data.state;
      // Mirror compaction state unconditionally: a missed compaction_end
      // would otherwise leave the "Stop compaction" UI stuck. No state
      // (wrapper destroyed) means nothing is compacting.
      if (phaseEventRevisionRef.current === phaseRevision) {
        const compacting = cancelledPromptRunIdRef.current !== runId && (state?.isCompacting ?? false);
        setIsCompacting(compacting);
        setCompactionStartedAt(compacting ? state?.compactionStartedAt ?? null : null);
        if (state && data.running) restoreStatusClock(state);
      }
      setQueuedMessages(normalizeQueuedMessages(state?.queuedMessages));
      if (state?.capabilities !== undefined) setCapabilities(state.capabilities);
      if (state?.toolPermission !== undefined) acceptToolPermission(state.toolPermission);
      if (state?.model && phaseEventRevisionRef.current === phaseRevision) {
        setCurrentModelOverride({ provider: state.model.provider, modelId: state.model.id });
        if (state.thinkingLevel !== undefined) setThinkingLevel(state.thinkingLevel as ThinkingLevelOption);
      }
      const busy = data.running && state
        && (state.isStreaming || state.isPromptRunning || state.isCompacting || state.runtime === "running" || state.runtime === "stopping");
      if (state?.runtime === "stopping") setAgentPhase({ kind: "stopping" });
      else if (state?.activeTools && phaseEventRevisionRef.current === phaseRevision && cancelledPromptRunIdRef.current !== runId) {
        const tools = state.activeTools;
        if (state.statusPhaseKind === "agent") setAgentPhase(null);
        else if (state.statusPhaseKind === "waiting_model") setAgentPhase({ kind: "waiting_model" });
        else if (state.statusPhaseKind === "running_command") setAgentPhase({ kind: "running_command" });
        else setAgentPhase((phase) => tools.length
          ? { kind: "running_tools", tools }
          : phase?.kind === "running_tools" || phase?.kind === "stopping" ? { kind: "waiting_model" } : phase);
      }
      // Context usage is useful while the run is still active (especially
      // across multi-tool turns), so do not defer it until idle settlement.
      if (state?.stats && statsSequence === statsRefreshSequence.current) setSessionStatsOverride(state.stats);
      if (state?.contextUsage !== undefined && statsSequence === statsRefreshSequence.current) setContextUsage(state.contextUsage ?? null);
      if (busy || !agentRunningRef.current) return;
      if (!isPromptCommandSettled(commandId, data.promptCommand)) return;
      if (state) {
        if (state.systemPrompt !== undefined) setSystemPrompt(state.systemPrompt ?? null);
        if (state.systemPromptBinding !== undefined) {
          setSystemPromptBinding(state.systemPromptBinding ?? null);
          const restoredSelection = selectionFromSystemPromptBinding(state.systemPromptBinding ?? null);
          systemPromptSelectionRef.current = restoredSelection;
          setSystemPromptSelection(restoredSelection);
        }
        if (state.extensionStatuses !== undefined) setExtensionStatuses(state.extensionStatuses ?? []);
        if (state.extensionWidgets !== undefined) setExtensionWidgets(state.extensionWidgets ?? []);
        if (state.capabilities !== undefined) setCapabilities(state.capabilities);
        if (state.toolPermission !== undefined) acceptToolPermission(state.toolPermission);
      }
      const reconciledInterruption = interruptionFromCommandState(data.promptCommand, state);
      if (reconciledInterruption) {
        suppressCompletionNotificationRef.current = true;
        setRunInterruption(reconciledInterruption);
      }
      await finishPromptWithoutStream(sid, runId);
    } catch {
      // Network still down — the next poll / visibility / online tick retries.
    } finally {
      if (reconciliationRef.current === request) reconciliationRef.current = null;
    }
  }, [finishPromptWithoutStream, isPromptCommandSettled, restoreStatusClock, acceptToolPermission]);

  // Recovery net for missed SSE events: while the agent is running, verify
  // against the server periodically and whenever the tab returns to the
  // foreground or the network comes back.
  useEffect(() => {
    if (!agentRunning) return;
    const reconcile = () => {
      // Read the ref on every tick: for brand-new sessions the id is
      // assigned only after ensure_session returns.
      const sid = sessionIdRef.current;
      if (sid) void reconcileAgentState(sid);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reconcile();
    };
    const interval = setInterval(reconcile, AGENT_STATE_RECONCILE_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", reconcile);
    return () => {
      clearInterval(interval);
      reconciliationRef.current?.controller.abort();
      reconciliationRef.current = null;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", reconcile);
    };
  }, [agentRunning, reconcileAgentState]);

  // A manual compaction has no prompt run. Keep recovering its server state
  // after navigation too, including a missed end event between GET and SSE.
  useEffect(() => {
    if (!isCompacting || agentRunning) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    let disposed = false;
    let pending = false;
    const controller = new AbortController();
    const reconcile = async () => {
      if (disposed || pending) return;
      pending = true;
      const revision = phaseEventRevisionRef.current;
      try {
        const res = await fetch(`/api/agent/${encodeURIComponent(sid)}?view=progress`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
        if (!res.ok) return;
        const data = await res.json() as { state?: AgentStateResponse };
        if (disposed || sessionIdRef.current !== sid || phaseEventRevisionRef.current !== revision || agentRunningRef.current) return;
        if (data.state?.isCompacting) {
          setCompactionStartedAt(data.state.compactionStartedAt ?? null);
        } else if (!manualCompactionPendingRef.current) {
          setIsCompacting(false);
          setCompactionStartedAt(null);
          if (!bashRunningRef.current) closeEvents();
          void loadSession(sid);
        }
      } catch {
        // Keep the current timer during a connection loss; retry on recovery.
      } finally {
        pending = false;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void reconcile();
    };
    void reconcile();
    const interval = window.setInterval(() => void reconcile(), AGENT_STATE_RECONCILE_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", reconcile);
    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", reconcile);
    };
  }, [agentRunning, closeEvents, isCompacting, loadSession]);

  useEffect(() => {
    agentRunningRef.current = agentRunning;
  }, [agentRunning]);

  const handleAgentEvent = useCallback((event: AgentEvent) => {
    if (event.type === "tool_review" && event.review) { acceptToolReviews([event.review as ToolReviewRecord]); return; }
    // Stop intent wins over buffered agent_start/tool/retry events, even
    // while the abort HTTP request or server cleanup is still pending.
    if (cancelledPromptRunIdRef.current === promptRunIdRef.current) return;
    if (agentRunningRef.current) {
      nestedCallsStore.beginRun(promptRunIdRef.current);
      nestedCallsStore.record(event);
    }
    phaseEventRevisionRef.current += 1;
    if (isRunProgressEvent(event.type)) activityClockRef.current = Date.now();
    if (["agent_start", "agent_end", "message_start", "message_update", "message_end", "tool_execution_start", "tool_execution_end"].includes(event.type)) {
      setStatusClock(null);
    }
    switch (event.type) {
      case "connected":
        if (agentRunningRef.current) liveHistoryRevisionRef.current += 1;
        break;
      case "prompt_started":
        if (typeof event.sessionId === "string" && typeof event.runId === "string" && typeof event.timestamp === "number") {
          if (typeof event.commandId === "string" && promptSubmissionRef.current?.commandId && promptSubmissionRef.current.commandId !== event.commandId) {
            promptSubmissionRef.current = null;
          }
          serverPromptRef.current = { sid: event.sessionId, id: event.runId };
          onPromptStarted?.(event.sessionId, event.runId, event.timestamp);
        }
        break;
      case "subagent_update":
        if (typeof event.parentSessionId === "string" && event.parentSessionId === sessionIdRef.current) {
          markSubagentChanged(event.parentSessionId);
        }
        if (event.background && event.status === "running") {
          backgroundSubagentsRef.current = true;
          setBackgroundSubagents(true);
        }
        break;
      case "background_task_update":
        if (typeof event.sessionId === "string") {
          markBackgroundTaskChanged(event.sessionId);
        }
        break;
      case "agent_start":
        if (!agentRunningRef.current && promptSubmissionRef.current && !promptSubmissionRef.current.pending) {
          promptSubmissionRef.current = null;
        }
        liveOutputFollowRef.current = true;
        setLiveOutputFollowPaused(false);
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase((phase) => reduceAgentPhase(phase, event));
        dispatch({ type: "start" });
        break;
      case "agent_end":
        // One logical prompt can emit multiple agent_end events before retrying,
        // compacting, or continuing messages queued by extension handlers.
        // Keep the stream open until prompt_done and server-idle settlement.
        if (!agentRunningRef.current && !bashRunningRef.current) break;
        setAgentPhase((phase) => reduceAgentPhase(phase, event));
        setRetryInfo(null);
        setExtensionDialog(null);
        dispatch({ type: "end" });
        break;
      case "prompt_done": {
        if (event.runId === serverPromptRef.current?.id) serverPromptRef.current = null;
        const eventInterruption = event.interruption as RunInterruptionInfo | undefined;
        if (eventInterruption) {
          suppressCompletionNotificationRef.current = true;
          setRunInterruption(eventInterruption);
        }
        const isUserAbort = event.aborted === true
          && (!event.abortReason || event.abortReason === "user_abort")
          && !eventInterruption;
        if (isUserAbort) break;
        if (event.aborted === true) suppressCompletionNotificationRef.current = true;
        if (!agentRunningRef.current && !bashRunningRef.current) break;
        // Extension commands can call pi.sendUserMessage(), which starts its
        // agent run asynchronously. In that case prompt_done for the command
        // arrives before agent_start for the injected message. Give that run
        // time to start and settle against server state instead of ending the
        // UI immediately and dropping its subsequent streaming events.
        if (sessionIdRef.current) {
          void waitForPromptSettlement(sessionIdRef.current, promptRunIdRef.current);
        }
        break;
      }
      case "prompt_error": {
        suppressCompletionNotificationRef.current = true;
        const eventInterruption = event.interruption as RunInterruptionInfo | undefined;
        if (eventInterruption) setRunInterruption(eventInterruption);
        const message = (event.errorMessage as string | undefined) ?? "Command failed";
        const errorCode = typeof event.errorCode === "string" ? event.errorCode : undefined;
        const errorDetails = event.errorDetails && typeof event.errorDetails === "object"
          ? event.errorDetails as Record<string, unknown>
          : undefined;
        const submissionKey = promptSubmissionRef.current?.idempotencyKey;
        if (errorCode && submissionKey) {
          failedPromptErrorsRef.current.set(submissionKey, {
            sendError: message,
            sendErrorCode: errorCode,
            ...(errorDetails ? { sendErrorDetails: errorDetails } : {}),
          });
          setMessages((prev) => prev.map((entry) => (
            entry.role === "user" && entry.clientPromptId === submissionKey
              ? {
                  ...entry,
                  sendUnconfirmed: false,
                  sendError: message,
                  sendErrorCode: errorCode,
                  ...(errorDetails ? { sendErrorDetails: errorDetails } : {}),
                }
              : entry
          )));
        }
        const notice = promptErrorNoticesRef.current.record(`${sessionIdRef.current}:${promptRunIdRef.current}`, message, "notice");
        const request = event.requestModel as { provider?: string; modelId?: string } | undefined;
        if (notice.show) addNotice({ id: notice.id, type: "error", message: request?.provider && request.modelId
          ? translateRef.current("chat.requestModel", { model: request.provider + "/" + request.modelId }) + "\n" + message : message });
        break;
      }
      case "extension_error":
        suppressCompletionNotificationRef.current = true;
        addNotice({
          type: "error",
          message: (event.error as string | undefined) ?? "Extension command failed",
        });
        break;
      case "message_start":
      case "message_update": {
        // Ignore streaming events arriving after this run already finished
        // (e.g. SSE data buffered while the tab was frozen, flushed after
        // reconcile) — they would resurrect a ghost streaming bubble.
        if (!agentRunningRef.current) break;
        const msg = event.message as Partial<AgentMessage> | undefined;
        if (msg?.role === "user") {
          break;
        }
        if (msg) {
          dispatch({ type: "update", message: normalizeToolCalls(msg as AgentMessage) });
          const now = Date.now();
          if (
            msg.role === "assistant"
            && sessionIdRef.current
            && now - lastContextUsageRefreshAtRef.current >= CONTEXT_USAGE_REFRESH_MS
          ) {
            lastContextUsageRefreshAtRef.current = now;
            void refreshContextUsage(sessionIdRef.current);
          }
        }
        setAgentPhase((phase) => reduceAgentPhase(phase, event));
        break;
      }
      case "message_end": {
        // Same late-event guard: after reconcile finished this run,
        // loadSession already loaded this message from the session file —
        // appending it again would duplicate it.
        if (!agentRunningRef.current) break;
        const completed = event.message as AgentMessage | undefined;
        if (completed) liveHistoryRevisionRef.current += 1;
        if (completed?.role === "toolResult") nestedCallsStore.finish(completed.toolCallId);
        if (completed?.role === "assistant" && completed.stopReason === "error") {
          suppressCompletionNotificationRef.current = true;
          const notice = promptErrorNoticesRef.current.record(`${sessionIdRef.current}:${promptRunIdRef.current}`, getAssistantErrorMessage(completed)!, "history");
          dispatchNotice({ type: "remove", id: notice.id });
        }
        if (completed && completed.role === "user") {
          // Delivered steering/follow-up messages surface here as user
          // messages. The run's initial prompt also emits one, but handleSend
          // already displayed it optimistically. Consume only its matching
          // optimistic bubble; later same-text queue deliveries must render.
          const delivered = normalizeToolCalls(completed);
          const materializedDelivery = userMessageHasPromptMaterialMarker(delivered);
          const deliveredKey = userMessageKey(delivered);
          const optimisticKey = optimisticUserMessageKeyRef.current;
          optimisticUserMessageKeyRef.current = null;
          // Queued attachments have no optimistic bubble. Once consumed, load
          // their canonical display projection instead of leaking runtime markers.
          if (materializedDelivery && !optimisticKey && sessionIdRef.current) {
            void loadSession(sessionIdRef.current, false, true);
          }
          setMessages((prev) => {
            if (delivered.role === "user" && delivered.clientPromptId && prev.some(message => message.role === "user" && message.clientPromptId === delivered.clientPromptId)) return prev;
            const optimisticIndex = prev.findIndex(message => message.role === "user"
              && userMessageKey(message) === optimisticKey
              && (!promptSubmissionRef.current?.idempotencyKey || message.clientPromptId === promptSubmissionRef.current.idempotencyKey));
            if (optimisticKey && optimisticIndex >= 0) {
              if (materializedDelivery) return prev;
              return optimisticKey === deliveredKey
                ? prev
                : prev.map((message, index) => index === optimisticIndex ? delivered : message);
            }
            if (materializedDelivery) return prev;
            return [...prev, delivered];
          });
        } else if (completed) {
          setMessages((prev) => {
            const normalized = normalizeToolCalls(completed);
            if (normalized.role === "toolResult") {
              const index = prev.findIndex((message) => message.role === "toolResult" && message.toolCallId === normalized.toolCallId);
              if (index >= 0) return prev.map((message, i) => i === index ? normalized : message);
            }
            return [...prev, normalized];
          });
        }
        dispatch({ type: "reset" });
        setAgentPhase((phase) => bashRunningRef.current ? null : reduceAgentPhase(phase, event));
        if ((completed?.role === "assistant" || completed?.role === "toolResult") && sessionIdRef.current) {
          void refreshContextUsage(sessionIdRef.current);
        }
        break;
      }
      case "bash_output": {
        if (!bashRunningRef.current || typeof event.output !== "string") break;
        const chunk = event.output;
        setPendingBash((current) => current ? { ...current, output: `${current.output ?? ""}${chunk}`.slice(-100_000) } : current);
        break;
      }
      case "tool_execution_update": {
        if (!agentRunningRef.current) break;
        if (typeof event.parentToolCallId === "string") break;
        const partial = event.partialResult as { content?: unknown; details?: unknown } | undefined;
        if (typeof event.toolCallId !== "string" || !Array.isArray(partial?.content)) break;
        const update: AgentMessage = {
          role: "toolResult", toolCallId: event.toolCallId,
          isStreaming: true,
          toolName: typeof event.toolName === "string" ? event.toolName : undefined,
          content: partial.content,
          details: partial.details,
        };
        setMessages((current) => {
          const index = current.findIndex((message) => message.role === "toolResult" && message.toolCallId === update.toolCallId);
          return index < 0 ? [...current, update] : current.map((message, i) => i === index ? update : message);
        });
        break;
      }
      case "tool_execution_start":
      case "tool_execution_end": {
        if (!agentRunningRef.current) break;
        if (event.toolName === "browser") refreshBrowserPreview(sessionIdRef.current);
        setAgentPhase((phase) => reduceAgentPhase(phase, event));
        break;
      }
      case "queue_update":
        setQueuedMessages({
          pendingInputs: event.pendingInputs as PendingInput[] | undefined,
          steering: [...((event.steering as string[] | undefined) ?? [])],
          followUp: [...((event.followUp as string[] | undefined) ?? [])],
        });
        break;
      case "tool_permission_changed":
        notifyDefaultToolPermissionChanged();
        if (event.permission) acceptToolPermission(event.permission as ToolPermissionState);
        break;
      case "capabilities_changed":
        if (event.capabilities) setCapabilities(event.capabilities as SessionCapabilitiesState);
        break;
      case "project_model_changed": {
        if (typeof event.provider === "string" && typeof event.modelId === "string") setCurrentModelOverride({ provider: event.provider, modelId: event.modelId });
        break;
      }
      case "model_fallback": {
        const commandId = promptSubmissionRef.current?.commandId;
        if (!agentRunningRef.current || (event.sessionId && event.sessionId !== sessionIdRef.current)
          || (commandId && event.commandId && commandId !== event.commandId)) break;
        const model = event.model as { provider?: string; id?: string } | undefined;
        if (model?.provider && model.id) setCurrentModelOverride({ provider: model.provider, modelId: model.id });
        if (typeof event.thinkingLevel === "string") setThinkingLevel(event.thinkingLevel as ThinkingLevelOption);
        const notice = readModelFallback(event);
        if (notice) addNotice({ id: "fallback-" + event.runId + "-" + notice.attempt, message: formatModelFallback(notice, translateRef.current) });
        break;
      }
      case "system_prompt_reloaded":
        if (typeof event.systemPrompt === "string") setSystemPrompt(event.systemPrompt);
        break;
      case "auto_retry_start":
        setRetryInfo(retryInfoFromEvent(event));
        break;
      case "auto_retry_end":
        setRetryInfo(null);
        break;
      case "auto_compaction_start":
      case "compaction_start":
        setIsCompacting(true);
        setCompactionStartedAt(typeof event.compactionStartedAt === "number" ? event.compactionStartedAt : null);
        setCompactError(null);
        setCompactResult(null);
        break;
      case "auto_compaction_end":
      case "compaction_end":
        // The initiating view still owns a blocking POST; keep its command
        // locked until that response settles, even when SSE finishes first.
        setIsCompacting(manualCompactionPendingRef.current);
        setCompactionStartedAt(null);
        if (!agentRunningRef.current && !bashRunningRef.current) closeEvents();
        if (event.errorMessage) {
          setCompactError(event.errorMessage as string);
          setCompactResult(null);
        } else if (!event.aborted) {
          setCompactResult(readCompactResult(event.result, (event.reason as string | undefined) ?? "auto"));
          setContextUsage(null);
          if (sessionIdRef.current) loadSession(sessionIdRef.current, false, true);
        }
        break;
      case "extension_ui_request":
        handleExtensionUiRequest(event as ExtensionUiRequest);
        break;
      case "workflow_update":
        if (event.snapshot && sessionIdRef.current) {
          applyInlineWorkflow(sessionIdRef.current, event.snapshot as WorkflowSnapshot, "ok");
        }
        break;
      case "entry_appended": {
        if (!agentRunningRef.current) break;
        const appended = extractAppendedCustomMessage(event.entry);
        if (appended) {
          liveHistoryRevisionRef.current += 1;
          setMessages((prev) => [...prev, appended]);
        }
        break;
      }
    }
  }, [addNotice, applyInlineWorkflow, closeEvents, handleExtensionUiRequest, loadSession, nestedCallsStore, onPromptStarted, refreshContextUsage, setExtensionDialog, waitForPromptSettlement, acceptToolPermission, acceptToolReviews]);
  handleAgentEventRef.current = handleAgentEvent;
  applyConnectedStateRef.current = (sid, state) => {
    if (!state || sessionIdRef.current !== sid) return;
    if (cancelledPromptRunIdRef.current === promptRunIdRef.current) return;
    if (state.isPromptRunning || state.isStreaming) {
      if (state.model) setCurrentModelOverride({ provider: state.model.provider, modelId: state.model.id });
      if (state.thinkingLevel) setThinkingLevel(state.thinkingLevel as ThinkingLevelOption);
      for (const notice of state.modelFallbacks ?? []) {
        addNotice({ id: "fallback-" + state.runId + "-" + notice.attempt, message: formatModelFallback(notice, translateRef.current) });
      }
    }
    if (state.runtime && state.runtime !== "idle") restoreStatusClock(state);
    const compacting = Boolean(state.isCompacting);
    setIsCompacting(compacting);
    setCompactionStartedAt(compacting ? state.compactionStartedAt ?? null : null);
    if (state.queuedMessages) setQueuedMessages(normalizeQueuedMessages(state.queuedMessages));
    if (state.runtime === "stopping") setAgentPhase({ kind: "stopping" });
    else if (state.activeTools) {
      const tools = state.activeTools;
      if (state.statusPhaseKind === "agent") setAgentPhase(null);
      else if (state.statusPhaseKind === "waiting_model") setAgentPhase({ kind: "waiting_model" });
      else if (state.statusPhaseKind === "running_command") setAgentPhase({ kind: "running_command" });
      else setAgentPhase((phase) => tools.length
        ? { kind: "running_tools", tools }
        : phase?.kind === "running_tools" || phase?.kind === "stopping" ? { kind: "waiting_model" } : phase);
    }
    const busy = Boolean(
      state.isStreaming
      || state.isPromptRunning
      || state.isCompacting
      || state.isBashRunning
      || (state.runtime && state.runtime !== "idle"),
    );
    if (
      agentRunningRef.current
      && !busy
      && preparingPromptRunIdRef.current !== promptRunIdRef.current
      && !promptSubmissionRef.current?.pending
    ) {
      void reconcileAgentState(sid);
    }
  };

  // A background child outlives the foreground prompt. Keep its parent's
  // stream subscribed without keeping the composer busy, and hydrate the
  // completed notification after reconnects or a missed agent_start.
  useEffect(() => {
    if (!backgroundSubagents) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    const controller = new AbortController();
    let pending = false;
    const reconcile = async () => {
      if (pending || controller.signal.aborted || sessionIdRef.current !== sid) return;
      pending = true;
      try {
        await ensureEventsConnected(sid);
        const runId = promptRunIdRef.current;
        const revision = phaseEventRevisionRef.current;
        const response = await fetch(`/api/agent/${encodeURIComponent(sid)}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]), cache: "no-store",
        });
        if (!response.ok) return;
        const result = await response.json() as { state?: AgentStateResponse };
        if (controller.signal.aborted || sessionIdRef.current !== sid || promptRunIdRef.current !== runId
          || phaseEventRevisionRef.current !== revision || preparingPromptRunIdRef.current === runId
          || promptSubmissionRef.current?.pending) return;
        const state = result.state;
        if (state?.subagentsRunning || state?.isStreaming || state?.isPromptRunning || state?.isCompacting) return;
        backgroundSubagentsRef.current = false;
        setBackgroundSubagents(false);
        if (agentRunningRef.current) await finishPromptWithoutStream(sid, runId);
        else { closeEvents(); await loadSession(sid); }
      } catch { /* The next visible poll recovers the durable notification. */ }
      finally { pending = false; }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void reconcile(); };
    void reconcile();
    const timer = window.setInterval(onVisible, AGENT_STATE_RECONCILE_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      controller.abort(); window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [backgroundSubagents, closeEvents, ensureEventsConnected, finishPromptWithoutStream, loadSession]);

  const resumeQueuedInput = useCallback(async (record: ChatCommandView, restore: () => Promise<ChatDraft>, send: () => Promise<ChatCommandView>) => {
    const sid = record.targetSessionId;
    if (sid !== sessionIdRef.current) throw new Error("Session changed");
    let startsRun = false;
    let runId = promptRunIdRef.current;
    let submission: typeof promptSubmissionRef.current = null;
    const startRunIfIdle = (): typeof promptSubmissionRef.current => {
      if (agentRunningRef.current) return submission;
      startsRun = true;
      sessionLoadAbortRef.current?.abort();
      closeEvents();
      runId = ++promptRunIdRef.current;
      cancelledPromptRunIdRef.current = null;
      promptSettlementByRunRef.current.clear();
      promptSettlementPollByRunRef.current.clear();
      promptSubmissionRef.current = null;
      optimisticUserMessageKeyRef.current = null;
      agentRunningRef.current = true;
      setAgentRunning(true);
      setAgentPhase({ kind: "waiting_model" });
      setReplyHistorySettling(false);
      setStatusClock(null);
      activityClockRef.current = Date.now();
      suppressCompletionNotificationRef.current = false;
      dispatch({ type: "start" });
      const nextSubmission = { runId, sid, idempotencyKey: record.idempotencyKey, pending: true, commandId: record.commandId };
      preparingPromptRunIdRef.current = runId;
      promptSubmissionRef.current = nextSubmission;
      return nextSubmission;
    };
    const assertCurrentRun = () => {
      if (sid !== sessionIdRef.current || runId !== promptRunIdRef.current || cancelledPromptRunIdRef.current === runId) throw new Error("Queue resume cancelled");
    };
    submission = startRunIfIdle();
    try {
      // Establish the cancellable run before any draft storage/network work.
      // A late restore must not clear Stop's marker or reopen the event stream.
      const draft = await restore();
      assertCurrentRun();
      let streamReady = false;
      do {
        // The previous run may finish naturally while restoring or connecting.
        // Only renew it after checking that Stop or a newer run did not win.
        submission = startRunIfIdle();
        streamReady = await observeEventStreamNonBlocking(
          ensureEventsConnected,
          sid,
          () => viewMountedRef.current && sid === sessionIdRef.current && runId === promptRunIdRef.current && cancelledPromptRunIdRef.current !== runId,
        );
        assertCurrentRun();
      } while (!agentRunningRef.current);
      // A busy session only accepts a queue-mode change here, not consumption.
      // Keep its message in the pending strip until message_end (or persisted
      // history) confirms delivery. Idle resume still starts an ordinary prompt.
      // Reuse the original durable identity; never infer delivery by text.
      if (startsRun && !record.operation) {
        const files = draft.files ?? [];
        const text = [draft.value.trim(), ...files.map(file => file.kind === "paste" && file.text != null ? file.text.trim()
          : `附件: ${file.name}（${file.size} 字节）${file.path ? `\n${file.path}` : ""}`)].filter(Boolean).join("\n\n");
        const content = draft.images?.length ? [...(text ? [{ type: "text" as const, text }] : []),
          ...draft.images.map(image => ({ type: "image" as const, source: { type: "base64" as const, media_type: image.mimeType, data: image.data } }))] : text;
        setMessages(current => current.some(message => message.role === "user" && message.clientPromptId === record.idempotencyKey) ? current
          : [...current, { role: "user", clientPromptId: record.idempotencyKey, content, recoveryDraft: draft, timestamp: record.acceptedAt }]);
      }
      if (startsRun) preparingPromptRunIdRef.current = null;
      const updated = await send();
      if (submission) submission.pending = false;
      if (!streamReady && viewMountedRef.current && sid === sessionIdRef.current && runId === promptRunIdRef.current && agentRunningRef.current) {
        void ensureEventsConnected(sid).catch(() => {});
        if (startsRun) void waitForPromptSettlement(sid, runId);
      }
      return updated;
    } catch (error) {
      if (startsRun && sid === sessionIdRef.current && runId === promptRunIdRef.current) {
        if (promptSubmissionRef.current === submission) promptSubmissionRef.current = null;
        void waitForPromptSettlement(sid, runId);
      }
      throw error;
    } finally {
      if (submission) submission.pending = false;
      if (startsRun && preparingPromptRunIdRef.current === runId) preparingPromptRunIdRef.current = null;
    }
  }, [closeEvents, ensureEventsConnected, waitForPromptSettlement]);

  const [pageTimingIds, setPageTimingIds] = useState<string[] | null>(null);
  const timingPromptIds = useMemo(() => pageTimingIds ?? chatTimingPromptIds(data?.context.messages ?? []), [data?.context.messages, pageTimingIds]);
  const sessionBundle = chatStateBundle?.sessionId === session?.id ? chatStateBundle : null;
  const chatCommands = useChatCommandOperations({
    conversationKey: commandConversationKey,
    sessionId: session?.id ?? null,
    scope: session?.id ?? `new:${newSessionCwd}`,
    timingPromptIds,
    catalog: commandCatalog,
    ensureSession: async () => sessionIdRef.current ?? await ensureNewSession(),
    loadCatalog: async () => {
      await loadSlashCommands();
      if (commandCatalogErrorRef.current) throw new Error(commandCatalogErrorRef.current);
      return commandCatalogRef.current;
    },
    connectModelEvents: ensureEventsConnected,
    sharedCommandStream,
    deferStandaloneStream: sessionHydrating,
    running: agentRunning || bashRunning,
    initialBundle: sessionBundle,
    resumeQueuedInput,
    uploadFiles: uploadPromptMaterialFiles,
    beginInterrupt: id => beginInterruptSubmission(promptSubmissionRef, sessionIdRef.current, promptRunIdRef.current, serverPromptRef.current, id),
    onAccepted: () => { if (isNew) promoteNewSession(); },
    onFinished: record => {
      if (record.targetSessionId !== sessionIdRef.current) return;
      if (record.operation?.result?.stats) setSessionStatsOverride(record.operation.result.stats);
      if (record.status === "completed" && record.operation?.command.name === "session") onSessionStatsPanelOpen?.();
      if (record.status === "completed" && record.operation?.command.name === "reload") {
        void loadSlashCommands();
        void loadModels();
        void sendAgentCommand<SessionCapabilitiesState>(record.targetSessionId, { type: "get_capabilities" }).then(setCapabilities).catch(() => {});
      }
      if (!record.operation && record.status === "failed" && (record.errorCode || record.errorMessage)) {
        suppressCompletionNotificationRef.current = true;
        const failureMessage = record.errorMessage ?? t("chat.sendFailed");
        const failureRecord = {
          sendError: failureMessage,
          ...(record.errorCode ? { sendErrorCode: record.errorCode } : {}),
          ...(record.errorDetails ? { sendErrorDetails: record.errorDetails } : {}),
        };
        if (record.idempotencyKey) {
          failedPromptErrorsRef.current.set(record.idempotencyKey, failureRecord);
          setMessages((prev) => prev.map((entry) => (
            entry.role === "user" && entry.clientPromptId === record.idempotencyKey
              ? { ...entry, sendUnconfirmed: false, ...failureRecord }
              : entry
          )));
        }
      }
      // Queue acknowledgement is not the end of the active model run.
      // Its disk snapshot may lag behind messages already delivered over SSE.
      if (agentRunningRef.current) void waitForPromptSettlement(record.targetSessionId, promptRunIdRef.current);
      else void loadSession(record.targetSessionId, false, true);
    },
  });

  const submitChatCommand = chatCommands.submit;
  const handleSend = useCallback(async (
    message: string,
    images?: AttachedImage[],
    files?: AttachedFile[],
    onDurable?: (clientPromptId?: string) => void,
    retryOfPromptIds?: string[],
    inputOptions?: ChatInputOptions,
    resumedQueuePromptId?: string,
  ) => {
    if (!workflowReady) { addNotice({ type: "error", message: t("laboratory.error") }); return false; }
    if (permissionSavingRef.current) return false;
    inputOptions = resumedQueuePromptId && message.trimStart().startsWith("/") ? { ...inputOptions, inputMode: "text" } : inputOptions;
    if (!workflowEnabled) inputOptions = { ...inputOptions, workflow: { mode: "agent" } };
    const trimmedMessage = message.trim();
    if (!trimmedMessage && !images?.length && !files?.length) return false;
    if (files?.some((file) => !file.path && file.text == null)) {
      addNotice({ type: "error", message: translateRef.current("chat.attachmentMissingPath") });
      return false;
    }
    if (inputOptions?.inputMode !== "text" && trimmedMessage.startsWith("/")) {
      return submitChatCommand(message, images, files, onDurable, inputOptions, retryOfPromptIds);
    }
    if (agentRunningRef.current || bashRunningRef.current || messageMutationRef.current) return false;
    const isSlashCommandPrompt = !images?.length && !files?.length && trimmedMessage.startsWith("/");

    const isBashCommand = !resumedQueuePromptId && !images?.length && !files?.length && trimmedMessage.startsWith("!");
    if (isBashCommand) {
      const isExcluded = trimmedMessage.startsWith("!!");
      const bashCmd = (isExcluded ? trimmedMessage.slice(2) : trimmedMessage.slice(1)).trim();
      if (!bashCmd) return false;
      let selectedMode = inputOptions?.workflow?.mode;
      const shellSessionId = sessionIdRef.current;
      const shellRunId = promptRunIdRef.current;
      if (!selectedMode && shellSessionId) {
        // Shortcuts and restored older drafts may omit options. Inspect the
        // persisted mode rather than treating omission as permission to execute.
        try {
          const response = await fetch(`/api/agent/${encodeURIComponent(shellSessionId)}/workflow`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
          if (!response.ok) throw await parseWorkflowLoadResponseError(response, t);
          const snapshot = await response.json() as WorkflowSnapshot;
          if (snapshot.sessionId !== shellSessionId || !["agent", "plan", "goal"].includes(snapshot.mode)) throw new Error(t("workflow.loadError"));
          selectedMode = snapshot.mode;
        } catch (cause) {
          if (sessionIdRef.current === shellSessionId && promptRunIdRef.current === shellRunId) {
            const failure = classifyWorkflowLoadException(cause, t);
            addNotice({ type: "error", message: failure.message });
          }
          return false;
        }
      }
      if (sessionIdRef.current !== shellSessionId || promptRunIdRef.current !== shellRunId
        || agentRunningRef.current || bashRunningRef.current || messageMutationRef.current) return false;
      if (selectedMode && selectedMode !== "agent") {
        addNotice({ type: "error", message: t("workflow.shellRequiresAgent") });
        return false;
      }
      await executeBashRef.current?.(bashCmd, isExcluded, inputOptions?.workflow);
      return true;
    }

    const promptRunId = promptRunIdRef.current + 1;
    sessionLoadAbortRef.current?.abort();
    preparingPromptRunIdRef.current = promptRunId;
    cancelledPromptRunIdRef.current = null;
    const isCurrentPrompt = () => promptRunIdRef.current === promptRunId
      && cancelledPromptRunIdRef.current !== promptRunId;
    promptSettlementByRunRef.current.clear();
    promptSettlementPollByRunRef.current.clear();

    const materialFiles = (files ?? []).filter((file) => !file.path && file.text != null);
    const pasteFiles = materialFiles.filter((file) => file.kind === "paste");
    const attachedTextFiles = materialFiles.filter((file) => file.kind !== "paste");
    const localFiles = (files ?? []).filter((file) => file.path);
    const displayMessage = [
      message.trim(),
      ...localFiles.map((file) => `附件: ${file.name}（${file.size} 字节）\n${file.path}`),
      ...attachedTextFiles.map((file) => `附件: ${file.name}（${file.size} 字节）`),
      ...pasteFiles.map((file) => file.text!.trim()),
    ]
      .filter(Boolean)
      .join("\n\n");

    const imageBlocks = images?.map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mimeType, data: img.data } }));
    const clientPromptId = resumedQueuePromptId ?? inputOptions?.submissionId ?? crypto.randomUUID();
    const recoveryDraft = { value: message, files: (files ?? []).map((file) => ({ ...file })), images: (images ?? []).map(({ data, mimeType }) => ({ data, mimeType })),
      ...(inputOptions ? { commandInput: persistentChatInputOptions(inputOptions) } : {}),
      ...(retryOfPromptIds?.length ? { retryOfPromptIds: [...new Set(retryOfPromptIds)] } : {}),
    };
    const userMsg: import("@/lib/types").UserMessage = {
      role: "user",
      clientPromptId,
      recoveryDraft,
      content: imageBlocks?.length
        ? [...(displayMessage ? [{ type: "text" as const, text: displayMessage }] : []), ...imageBlocks]
        : displayMessage,
      timestamp: Date.now(),
    };
    const replacement = replaceFailedPromptMessage(messages, entryIds, userMsg);
    setMessages(replacement.messages);
    setEntryIds(replacement.entryIds);
    optimisticUserMessageKeyRef.current = userMessageKey(userMsg);
    cancelPreparedPromptRef.current = () => {
      setMessages((current) => current.map((entry) => entry === userMsg ? { ...entry, sendError: t("chat.sendCancelled") } : entry));
    };
    promptRunIdRef.current = promptRunId;
    promptSubmissionRef.current = null;
    setReplyHistorySettling(false);
    setRunInterruption(null);
    suppressCompletionNotificationRef.current = false;
    agentRunningRef.current = true;
    setStatusClock(null);
    activityClockRef.current = Date.now();
    setAgentRunning(true);
    setAgentPhase(isSlashCommandPrompt ? { kind: "running_command" } : { kind: "waiting_model" });
    dispatch({ type: "start" });
    pendingScrollToUserRef.current = true;
    completionScrollAllowedRef.current = true;
    liveOutputFollowRef.current = true;
    disclosurePausedFollowRef.current = false;
    setLiveOutputFollowPaused(false);

    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    let sentSessionId: string | null = null;
    let promptRequestStarted = false;
    const recovery: PendingPrompt = { branchAnchorId: entryIds.findLast(Boolean), id: clientPromptId, scope: sessionIdRef.current ?? `new:${newSessionCwd}`, message: userMsg, draft: recoveryDraft };
    const sendPrompt = async (sid: string, promptMaterials: PromptMaterialReference[]) => {
      // Preparation has ended, so Stop must reach the server. Admission is
      // still pending until the POST returns its exact queued command receipt.
      const submission = { runId: promptRunId, sid, idempotencyKey: clientPromptId, pending: true, commandId: null as string | null };
      promptSubmissionRef.current = submission;
      promptRequestStarted = true;
      try {
        const receipt = await sendAgentCommand<DispatchReceipt>(sid, {
          type: "prompt",
          ...(inputOptions?.inputMode === "text" ? { type: "submit_input", inputMode: "text" } : {}),
          uiLocale: locale,
          idempotencyKey: clientPromptId,
          message,
          ...(localFiles.length ? { localFiles: localFiles.map(({ name, size, path }) => ({ name, size, path })) } : {}),
          ...(inputOptions?.replyInputs ? { replyInputs: inputOptions.replyInputs } : {}),
          ...(inputOptions?.workflow ? { workflow: inputOptions.workflow } : {}),
          ...(promptMaterials.length ? { materials: promptMaterials } : {}),
          ...(piImages?.length ? { images: piImages } : {}),
          ...(inputOptions?.resumeInterrupted ? { resumeInterrupted: true } : {}),
        });
        // A late acknowledgement belongs only to this submission object.
        // Stop's exact-key cancellation intent also covers admission after it.
        if (receipt?.sessionId === sid) {
          submission.commandId = receipt.commandId;
        }
      } finally {
        submission.pending = false;
      }
    };
    const observePrompt = async (sid: string) => {
      if (!viewMountedRef.current) return false;
      try {
        await ensureEventsConnected(sid);
        return true;
      } catch (error) {
        // A captured submission still belongs to sid after navigation. A
        // failed observation is not a failed admission: POST starts the
        // runtime independently and uses the original durable idempotency key.
        if (viewMountedRef.current && !(error instanceof EventStreamConnectionError)) throw error;
        return false;
      }
    };
    let promptStreamReady = false;
    const restorePromptObservation = (sid: string) => {
      if (!viewMountedRef.current || sessionIdRef.current !== sid || !isCurrentPrompt() || !agentRunningRef.current) return;
      // Reopen observation, not the POST. The receipt/state poll also handles
      // a prompt that finishes before the event stream can return.
      void ensureEventsConnected(sid).catch(() => {});
      void waitForPromptSettlement(sid, promptRunId);
    };

    try {
      // Commit original text and attachment bytes before starting network work.
      await savePendingPrompt(recovery);
      if (!isCurrentPrompt()) return false;
      onDurable?.(clientPromptId);
      const promptMaterials = materialFiles.length ? await uploadPromptMaterialFiles(materialFiles) : [];
      if (!isCurrentPrompt()) return false;
      if (isNew && newSessionCwd) {
        const existingSid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
        const sid = existingSid ?? await ensureNewSession();
        if (!isCurrentPrompt()) return false;

        if (sid) {
          sentSessionId = sid;
          await savePendingPrompt({ ...recovery, scope: sid });
          if (!isCurrentPrompt()) return false;
          promoteNewSession(0, displayMessage.slice(0, 2_000));
          promptStreamReady = await observePrompt(sid);
          if (!isCurrentPrompt()) return false;
          preparingPromptRunIdRef.current = null;
          cancelPreparedPromptRef.current = null;
          await sendPrompt(sid, promptMaterials);
        }
      } else if (session) {
        sentSessionId = session.id;
        promptStreamReady = await observePrompt(session.id);
        if (!isCurrentPrompt()) return false;
        preparingPromptRunIdRef.current = null;
        cancelPreparedPromptRef.current = null;
        await sendPrompt(session.id, promptMaterials);
      }
      if (sentSessionId && !promptStreamReady) restorePromptObservation(sentSessionId);
      else if (viewMountedRef.current && isCurrentPrompt() && isSlashCommandPrompt && sentSessionId) {
        void waitForPromptSettlement(sentSessionId, promptRunId);
      }
      return isCurrentPrompt() && promptRequestStarted;
    } catch (e) {
      if (!isCurrentPrompt()) return false;
      if (!viewMountedRef.current) return false; // Durable recovery owns failure feedback on return.
      console.error("Failed to send message:", e);
      // A failed prompt POST is ambiguous: the server may have accepted it
      // before the response connection was lost. Keep SSE alive until the
      // server confirms idle so a real run cannot continue unseen.
      const definitivelyRejected = e instanceof AgentCommandError && e.status >= 400 && e.status < 500;
      if (promptRequestStarted && sentSessionId && !definitivelyRejected) {
        if (!promptStreamReady) restorePromptObservation(sentSessionId);
        else void waitForPromptSettlement(sentSessionId, promptRunId);
        return false;
      }
      agentRunningRef.current = false;
      closeEvents();
      const optimisticKey = optimisticUserMessageKeyRef.current;
      const sendError = e instanceof EventStreamConnectionError
        ? e.message
        : e instanceof Error ? e.message : String(e);
      const sendErrorCode = e instanceof AgentCommandError ? e.code : undefined;
      const sendErrorDetails = e instanceof AgentCommandError ? e.details : undefined;
      failedPromptErrorsRef.current.set(clientPromptId, {
        sendError,
        ...(sendErrorCode ? { sendErrorCode } : {}),
        ...(sendErrorDetails ? { sendErrorDetails } : {}),
      });
      if (optimisticKey) {
        setMessages((prev) => {
          return prev.map(entry => entry.role === "user" && entry.clientPromptId === clientPromptId
            ? {
                ...entry,
                sendUnconfirmed: false,
                sendError,
                ...(sendErrorCode ? { sendErrorCode } : {}),
                ...(sendErrorDetails ? { sendErrorDetails } : {}),
              }
            : entry);
        });
      }
      // Surface startup, session, and event-stream failures instead of leaving
      // the composer apparently inert. The prompt never reached the agent in
      // this branch, so put the text back without clobbering newer input.
      addNotice({
        type: "error",
        message: sendError,
      });
      optimisticUserMessageKeyRef.current = null;
      setAgentRunning(false);
      setAgentPhase(null);
      dispatch({ type: "end" });
      return false;
    } finally {
      if (preparingPromptRunIdRef.current === promptRunId) {
        preparingPromptRunIdRef.current = null;
        cancelPreparedPromptRef.current = null;
      }
    }
  }, [messages, entryIds, isNew, newSessionCwd, session, ensureNewSession, ensureEventsConnected, promoteNewSession, waitForPromptSettlement, addNotice, closeEvents, t, locale, submitChatCommand, workflowEnabled, workflowReady]);

  const handleResumeInterrupted = useCallback(async (interruption?: RunInterruptionInfo | null) => {
    if (agentRunningRef.current || bashRunningRef.current) return;
    await handleSend(buildInterruptionResumePrompt(interruption), undefined, undefined, undefined, undefined, { resumeInterrupted: true });
  }, [handleSend]);

  const handleDismissInterruption = useCallback(() => {
    setRunInterruption(null);
  }, []);

  const handleWorkflowAction = useCallback(async (action: WorkflowAction): Promise<WorkflowSnapshot> => {
    const sid = sessionIdRef.current;
    if (!sid) throw new Error(t("workflow.actionError"));
    const submittedAction = action.action === "revise" && action.feedback !== undefined
      ? { ...action, submissionId: crypto.randomUUID() }
      : action;
    const startsRun = action.action === "approve" || action.action === "resume" || (action.action === "revise" && action.feedback !== undefined);
    if (startsRun && (agentRunningRef.current || bashRunningRef.current)) throw new Error(t("workflow.stale"));
    let runId = promptRunIdRef.current;
    let submission: typeof promptSubmissionRef.current = null;
    let requestStarted = false;
    let definitivelyNotStarted = false;
    if (startsRun) {
      sessionLoadAbortRef.current?.abort();
      closeEvents();
      runId = ++promptRunIdRef.current;
      cancelledPromptRunIdRef.current = null;
      promptSettlementByRunRef.current.clear();
      promptSettlementPollByRunRef.current.clear();
      submission = { runId, sid, idempotencyKey: `workflow:${sid}:${action.runId}:${action.expectedRevision}:${action.action}${submittedAction.submissionId ? `:${submittedAction.submissionId}` : ""}`, pending: true, commandId: null };
      promptSubmissionRef.current = submission;
      preparingPromptRunIdRef.current = runId;
      optimisticUserMessageKeyRef.current = null;
      agentRunningRef.current = true;
      setAgentRunning(true);
      setAgentPhase({ kind: "waiting_model" });
      setReplyHistorySettling(false);
      setStatusClock(null);
      activityClockRef.current = Date.now();
      suppressCompletionNotificationRef.current = false;
      dispatch({ type: "start" });
    }
    let workflowStreamReady = !startsRun;
    try {
      if (action.action === "revise" && action.feedback !== undefined && submission) {
        const draft = { value: action.feedback, files: [], images: [] };
        const message: import("@/lib/types").UserMessage = {
          role: "user", clientPromptId: submission.idempotencyKey, content: action.feedback,
          recoveryDraft: draft, timestamp: Date.now(),
        };
        // As with ordinary sends, retain the user's text before network work;
        // only a disk-backed session receipt can retire this recovery copy.
        await savePendingPrompt({ id: submission.idempotencyKey, scope: sid, branchAnchorId: entryIds.findLast(Boolean), message, draft });
      }
      if (startsRun) {
        workflowStreamReady = await observeEventStreamNonBlocking(
          ensureEventsConnected,
          sid,
          () => viewMountedRef.current && sessionIdRef.current === sid && promptRunIdRef.current === runId && cancelledPromptRunIdRef.current !== runId,
        );
      }
      if (sessionIdRef.current !== sid || promptRunIdRef.current !== runId || (startsRun && cancelledPromptRunIdRef.current === runId)) throw new Error(t("chat.sendCancelled"));
      if (startsRun) preparingPromptRunIdRef.current = null;
      requestStarted = true;
      const response = await fetch(`/api/agent/${encodeURIComponent(sid)}/workflow`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...submittedAction, uiLocale: locale }),
      });
      definitivelyNotStarted = response.status >= 400 && response.status < 500;
      const result = await response.json() as { snapshot?: WorkflowSnapshot; promptStarted?: boolean; commandId?: string; idempotencyKey?: string; error?: string };
      if (!response.ok || !result.snapshot) throw new Error(result.error ?? (response.status === 409 ? t("workflow.stale") : t("workflow.actionError")));
      definitivelyNotStarted = result.promptStarted === false;
      if (submission) {
        submission.commandId = result.commandId ?? null;
        if (result.idempotencyKey) submission.idempotencyKey = result.idempotencyKey;
      }
      return result.snapshot;
    } finally {
      if (submission) submission.pending = false;
      if (startsRun && preparingPromptRunIdRef.current === runId) preparingPromptRunIdRef.current = null;
      if (startsRun && sessionIdRef.current === sid && promptRunIdRef.current === runId && agentRunningRef.current) {
        if (!requestStarted || definitivelyNotStarted) {
          suppressCompletionNotificationRef.current = true;
          void finishPromptWithoutStream(sid, runId);
        } else {
          if (!workflowStreamReady && viewMountedRef.current) void ensureEventsConnected(sid).catch(() => {});
          void waitForPromptSettlement(sid, runId);
        }
      }
    }
  }, [closeEvents, ensureEventsConnected, entryIds, finishPromptWithoutStream, t, locale, waitForPromptSettlement]);

  const executeBash = useCallback(async (command: string, excludeFromContext: boolean, workflow?: WorkflowPromptOptions) => {
    if (agentRunningRef.current || bashRunningRef.current) return;
    const inputText = `${excludeFromContext ? "!!" : "!"}${command}`;
    bashRunningRef.current = true;
    setStatusClock(null);
    activityClockRef.current = Date.now();
    setPendingBash({ command, excludeFromContext });
    setBashRunning(true);
    try {
      const sid = sessionIdRef.current ?? session?.id ?? await ensureNewSession();
      if (!sid) throw new Error("Unable to create a session for the shell command");
      const streamReady = await observeEventStreamNonBlocking(
        ensureEventsConnected,
        sid,
        () => viewMountedRef.current && sessionIdRef.current === sid,
      );
      if (!streamReady && viewMountedRef.current && sessionIdRef.current === sid) {
        void ensureEventsConnected(sid).catch(() => {});
      }
      await sendAgentCommand(sid, {
        type: "bash",
        command,
        excludeFromContext,
        ...(workflow ? { workflow } : {}),
      });
      await loadSession(sid);
      promoteNewSession(1, inputText);
    } catch (e) {
      console.error("Failed to execute shell command:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      opts.chatInputRef?.current?.insertIfEmpty(inputText);
    } finally {
      bashRunningRef.current = false;
      setPendingBash(null);
      setBashRunning(false);
      if (!agentRunningRef.current) closeEvents();
    }
  }, [addNotice, closeEvents, ensureEventsConnected, ensureNewSession, loadSession, opts.chatInputRef, promoteNewSession, session]);
  executeBashRef.current = executeBash;

  const handleAbort = useCallback(async () => {
    const sid = sessionIdRef.current;
    const runId = promptRunIdRef.current;
    if (abortRequestRunIdRef.current === runId) return;
    if (sid && backgroundSubagentsRef.current && !agentRunningRef.current && !bashRunningRef.current) {
      abortRequestRunIdRef.current = runId;
      try { await sendAgentCommand(sid, { type: "abort" }, { timeoutMs: 10_000 }); }
      catch (error) {
        addNotice({ type: "error", message: t("chat.stopFailed", { reason: error instanceof Error ? error.message : String(error) }) });
      } finally {
        if (abortRequestRunIdRef.current === runId) abortRequestRunIdRef.current = null;
      }
      return;
    }
    suppressCompletionNotificationRef.current = true;
    if (bashRunningRef.current) {
      if (!sid) return;
      try {
        await sendAgentCommand(sid, { type: "abort_bash" }, { timeoutMs: 10_000 });
      } catch (e) {
        addNotice({ type: "error", message: t("chat.stopFailed", { reason: e instanceof Error ? e.message : String(e) }) });
      }
      return;
    }
    if (!agentRunningRef.current) return;
    cancelledPromptRunIdRef.current = runId;
    setAgentPhase({ kind: "stopping" });
    setRetryInfo(null);
    setIsCompacting(false);
    setCompactionStartedAt(null);
    setExtensionDialog(null);
    setExtensionCustomUi(null);
    if (preparingPromptRunIdRef.current === runId) {
      cancelPreparedPromptRef.current?.();
      cancelPreparedPromptRef.current = null;
      void finishPromptWithoutStream(null, runId);
      return;
    }
    if (!sid) return;
    abortRequestRunIdRef.current = runId;
    try {
      const submission = promptSubmissionRef.current;
      const tracked = submission?.runId === runId && submission.sid === sid;
      const target = tracked ? submission.interruptTarget : undefined;
      const command = tracked
        ? { type: "cancel_prompt_submission", idempotencyKey: submission.idempotencyKey,
          ...(submission.commandId ? { promptCommandId: submission.commandId } : {}) }
        : { type: "abort" };
      const stopped = await sendAgentCommand<PromptCancellationReceipt>(sid, command, { timeoutMs: 10_000 });
      if (tracked && !target && (stopped?.status === "completed" || stopped?.status === "failed" || stopped?.status === "expired")) {
        const active = serverPromptRef.current;
        const fallbackAbort = active?.sid === sid ? { type: "abort", runId: active.id } : { type: "abort" };
        await sendAgentCommand<AbortReceipt>(sid, fallbackAbort, { timeoutMs: 10_000 });
      }
      if (target) {
        const original = target.expectedRunId ? { type: "abort", runId: target.expectedRunId }
          : target.expectedSubmissionId ? { type: "cancel_prompt_submission", idempotencyKey: target.expectedSubmissionId }
          : null;
        if (!original) return;
        const prior = await sendAgentCommand<AbortReceipt | PromptCancellationReceipt>(sid, original, { timeoutMs: 10_000 });
        const active = serverPromptRef.current;
        if (promptSubmissionRef.current !== submission || prior.status === "cancellation_pending"
          || (prior.status === "idle" && !stopped.runId)
          || (active?.sid === sid && active.id !== prior.runId && active.id !== stopped.runId)) return;
      }
      if (promptRunIdRef.current !== runId || sessionIdRef.current !== sid) return;
      setQueuedMessages({ steering: [], followUp: [] });
      void finishPromptWithoutStream(sid, runId);
    } catch (e) {
      if (promptRunIdRef.current !== runId) return;
      addNotice({ type: "error", message: t("chat.stopFailed", { reason: e instanceof Error ? e.message : String(e) }) });
    } finally {
      if (abortRequestRunIdRef.current === runId) abortRequestRunIdRef.current = null;
    }
  }, [addNotice, finishPromptWithoutStream, setExtensionDialog, t]);

  const handleDeleteMessage = useCallback(async (message: AgentMessage, entryId?: string) => {
    if (messageMutationRef.current || agentRunningRef.current || bashRunningRef.current || isCompacting) throw new Error(t("chat.deleteMessageBusy"));
    const sid = sessionIdRef.current;
    const promptId = message.role === "user" ? message.clientPromptId : undefined;
    if (!entryId && !promptId) throw new Error(t("chat.deleteMessageUnavailable"));
    messageMutationRef.current = true;
    setDeletingMessage(true);
    historyRevisionRef.current++;
    sessionLoadAbortRef.current?.abort();
    try {
      let deletedIds: string[] = [];
      if (entryId) {
        if (!sid) throw new Error(t("chat.deleteMessageUnavailable"));
        const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/messages/${encodeURIComponent(entryId)}`, { method: "DELETE", signal: AbortSignal.timeout(30_000) });
        const result = await res.json() as { success?: boolean; error?: string; deletedIds?: string[] };
        if (!res.ok || !result.success) throw new Error(result.error ?? `HTTP ${res.status}`);
        deletedIds = result.deletedIds ?? [entryId];
      }
      // An explicit user deletion can retire a recovery copy without a receipt.
      if (promptId) await confirmPendingPrompts([...new Set([promptId, ...(message.role === "user" ? message.recoveryDraft?.retryOfPromptIds ?? [] : [])])]);
      if (sessionIdRef.current !== sid) return;
      const remove = new Set(deletedIds);
      const retainedMessages: AgentMessage[] = [];
      const retainedEntryIds: string[] = [];
      let deletedUserBoundary = false;
      for (const [index, entry] of messages.entries()) {
        const deletedEntry = remove.has(entryIds[index]);
        if (deletedEntry || (promptId && entry.role === "user" && entry.clientPromptId === promptId)) {
          deletedUserBoundary ||= deletedEntry && (entry.role === "user" || entry.followsDeletedPrompt === true);
          continue;
        }
        retainedMessages.push(deletedUserBoundary && entry.role !== "user" ? { ...entry, followsDeletedPrompt: true } : entry);
        retainedEntryIds.push(entryIds[index]);
        deletedUserBoundary = false;
      }
      setMessages(retainedMessages);
      setEntryIds(retainedEntryIds);
      if (sid) forgetSessionHistory(sid);
      if (entryId && sid) {
        await loadSession(sid);
        if (activeLeafId) { setActiveLeafId(activeLeafId); await loadContext(sid, activeLeafId); }
      }
    } finally { messageMutationRef.current = false; setDeletingMessage(false); }
  }, [activeLeafId, entryIds, isCompacting, loadContext, loadSession, messages, t]);

  const handleFork = useCallback(async (entryId: string, includeEntry = false) => {
    if (bashRunningRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    setForkingEntryId(entryId);
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
        type: "fork",
        entryId,
        includeEntry,
      });
      const { cancelled, newSessionId } = result ?? {};
      if (!cancelled && newSessionId) {
        onSessionForked?.(newSessionId);
      }
    } catch (e) {
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setForkingEntryId(null);
    }
  }, [onSessionForked, addNotice]);

  const handleBranch = useCallback((entryId: string) => handleFork(entryId, true), [handleFork]);

  const handleNavigate = useCallback(async (entryId: string): Promise<boolean> => {
    const sid = sessionIdRef.current;
    if (!sid || agentRunningRef.current || bashRunningRef.current || isCompacting) throw new Error(t("history.busy"));
    // Older recovery records predate branch association; retain them on the
    // branch being left rather than injecting them into every future branch.
    if (activeLeafId) {
      const pending = await readPendingPrompts(sid);
      await Promise.all(pending.filter(record => !record.branchAnchorId).map(record => savePendingPrompt({ ...record, branchAnchorId: activeLeafId })));
    }
    const result = await sendAgentCommand<{ cancelled?: boolean }>(sid, { type: "navigate_tree", targetId: entryId });
    if (result?.cancelled || sessionIdRef.current !== sid) return false;
    editedBranchRef.current = { sid, target: entryId, previousLeaf: editedBranchRef.current?.sid === sid ? editedBranchRef.current.previousLeaf : data?.leafId ?? activeLeafId };
    if (!await loadContext(sid, entryId)) throw new Error(t("history.loadError"));
    setActiveLeafId(entryId);
    notifySessionHistoryChanged(sid);
    return true;
  }, [activeLeafId, data?.leafId, isCompacting, loadContext, t]);

  const handleRewindRecovery = useCallback(async (message: import("@/lib/types").UserMessage) => {
    if (agentRunningRef.current || bashRunningRef.current || isCompacting) throw new Error(t("history.busy"));
    const index = messages.findIndex(entry => entry.role === "user" && entry.clientPromptId === message.clientPromptId);
    if (index < 0 || !message.clientPromptId || entryIds[index]) throw new Error(t("history.loadError"));
    const sid = sessionIdRef.current;
    const prefix = messages.slice(0, index);
    const prefixIds = entryIds.slice(0, index);
    const target = prefixIds.filter(Boolean).at(-1);
    // A local failure has no tree entry. Navigate only if later persisted
    // history exists; otherwise the runtime is already at its parent.
    if (!target && entryIds.slice(index).some(Boolean)) throw new Error(t("history.loadError"));
    if (target && entryIds.slice(index).some(Boolean) && !await handleNavigate(target)) return false;
    if (sessionIdRef.current !== sid) return false;
    const retired = messages.slice(index).flatMap((entry, offset) => entry.role === "user" && !entryIds[index + offset] && entry.clientPromptId
      ? [entry.clientPromptId, ...(entry.recoveryDraft?.retryOfPromptIds ?? [])] : []);
    await Promise.all([...new Set(retired)].map(dismissPendingPrompt));
    if (sessionIdRef.current !== sid) return false;
    historyRevisionRef.current++;
    sessionLoadAbortRef.current?.abort();
    setMessages(prefix);
    setEntryIds(prefixIds);
    return true;
  }, [messages, entryIds, isCompacting, handleNavigate, t]);

  const handleLeafChange = useCallback(async (leafId: string | null) => {
    if (bashRunningRef.current) return;
    editedBranchRef.current = null;
    setActiveLeafId(leafId);
    const sid = sessionIdRef.current;
    if (!sid) return;
    await loadContext(sid, leafId);
    if (leafId) {
      sendAgentCommand<{ cancelled?: boolean }>(sid, { type: "navigate_tree", targetId: leafId })
        .then(result => { if (!result?.cancelled) notifySessionHistoryChanged(sid); })
        .catch(() => {});
    }
  }, [loadContext]);

  const switchHistoryBranch = useCallback(async (leafId: string): Promise<boolean> => {
    const sid = sessionIdRef.current;
    if (!sid || agentRunningRef.current || bashRunningRef.current || isCompacting) throw new Error(t("history.busy"));
    const result = await sendAgentCommand<{ cancelled?: boolean }>(sid, { type: "navigate_tree", targetId: leafId });
    if (result?.cancelled || sessionIdRef.current !== sid) return false;
    if (!await loadContext(sid, leafId)) throw new Error(t("history.loadError"));
    editedBranchRef.current = null;
    setActiveLeafId(leafId);
    notifySessionHistoryChanged(sid);
    return true;
  }, [isCompacting, loadContext, t]);

  const forkHistoryQuestion = useCallback(async (entryId: string, draft: ChatDraft): Promise<boolean> => {
    const sid = sessionIdRef.current;
    if (!sid || agentRunningRef.current || bashRunningRef.current || isCompacting) throw new Error(t("history.busy"));
    const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, { type: "fork", entryId });
    if (result?.cancelled || !result?.newSessionId) return false;
    // Seed only the newly-created conversation. The originating draft is untouched.
    setDraft(result.newSessionId, draft);
    if (sessionIdRef.current === sid) onSessionForked?.(result.newSessionId);
    return true;
  }, [isCompacting, onSessionForked, t]);

  const handleModelChange = useCallback(async (provider: string, modelId: string): Promise<boolean> => {
    if (isNew) {
      const selectedModel = { provider, modelId };
      const previousOverride = newSessionModelOverrideRef.current;
      const previousDisplayModel = previousOverride ?? newSessionDefaultModel;
      newSessionModelOverrideRef.current = selectedModel;
      setNewSessionModel(selectedModel);
      setPendingModel(selectedModel);
      const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
      if (!sid) return true;
      return runModelChange(
        async () => {
          await sendAgentCommand(sid, { type: "set_model", provider, modelId });
        },
        (e) => {
          console.error("Failed to set model:", e);
          if (newSessionModelOverrideRef.current === selectedModel) {
            newSessionModelOverrideRef.current = previousOverride;
            setNewSessionModel(previousOverride);
            setPendingModel(previousDisplayModel);
            addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
          }
        },
      );
    }
    const sid = sessionIdRef.current;
    if (!sid) return false;
    return runModelChange(
      async () => {
        const streamReady = await observeEventStreamNonBlocking(
          ensureEventsConnected,
          sid,
          () => sessionIdRef.current === sid,
        );
        if (!streamReady && sessionIdRef.current === sid) void ensureEventsConnected(sid).catch(() => {});
        try {
          let result: { compacted?: boolean } | undefined;
          try {
            result = await sendAgentCommand<{ compacted?: boolean }>(sid, { type: "set_model", provider, modelId });
          } catch (error) {
            // Compaction may already have changed the transcript even if the
            // smaller model could not be selected.
            await loadSession(sid, true).catch(() => undefined);
            throw error;
          }
          if (sessionIdRef.current !== sid) return;
          setCurrentModelOverride({ provider, modelId });
          // Re-read the persisted model_change metadata only after selection succeeds.
          // Keep the conversation visible while its lightweight divider is hydrated.
          await loadSession(sid, Boolean(result?.compacted)).catch(() => undefined);
          await refreshContextUsage(sid);
        } finally {
          if (!agentRunningRef.current && !bashRunningRef.current) closeEvents();
        }
      },
      (e) => {
        console.error("Failed to set model:", e);
        addNotice({ type: "error", message: t("modelCompaction.switchFailed", { error: e instanceof Error ? e.message : String(e) }) });
      },
    );
  }, [addNotice, closeEvents, ensureEventsConnected, isNew, loadSession, newSessionDefaultModel, refreshContextUsage, setNewSessionModel, t]);

  const handleCompact = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid || isCompacting || manualCompactionPendingRef.current) return;
    manualCompactionPendingRef.current = true;
    setIsCompacting(true);
    setCompactionStartedAt(null);
    setCompactError(null);
    setCompactResult(null);
    try {
      const streamReady = await observeEventStreamNonBlocking(
        ensureEventsConnected,
        sid,
        () => viewMountedRef.current && sessionIdRef.current === sid,
      );
      if (!streamReady && viewMountedRef.current && sessionIdRef.current === sid) {
        void ensureEventsConnected(sid).catch(() => {});
      }
      const result = await sendAgentCommand<CompactCommandResult>(sid, { type: "compact" });
      if (sessionIdRef.current !== sid) return;
      setCompactResult(readCompactResult(result, "manual"));
      setContextUsage(null);
      await loadSession(sid, true, true);
    } catch (e) {
      setCompactError(e instanceof Error ? e.message : String(e));
      setCompactResult(null);
    } finally {
      manualCompactionPendingRef.current = false;
      setIsCompacting(false);
      setCompactionStartedAt(null);
      if (!agentRunningRef.current && !bashRunningRef.current) closeEvents();
    }
  }, [closeEvents, ensureEventsConnected, isCompacting, loadSession]);

  const handleDismissCompactError = useCallback(() => {
    setCompactError(null);
  }, []);

  const handleDismissCompactResult = useCallback(() => {
    setCompactResult(null);
  }, []);

  const modelLoadIdRef = useRef(0);
  const loadModels = useCallback(async (signal?: AbortSignal, forceRefresh = false) => {
    const loadId = ++modelLoadIdRef.current;
    const modelCwd = newSessionCwd ?? session?.cwd ?? "";
    const d = await fetchModelCatalog({
      forceRefresh,
      settingsRevision: modelsRefreshKey,
      ...(modelCwd ? { cwd: modelCwd } : {}),
      ...(signal ? { signal } : {}),
    });
    if (signal?.aborted || loadId !== modelLoadIdRef.current) return;
    setModelNames(d.models);
    setModelError(d.modelError ?? null);
    setModelThinkingLevels(d.thinkingLevels ?? {});
    setModelThinkingLevelMaps(d.thinkingLevelMaps ?? {});
    const nextModelList = d.modelList ?? [];
    setModelList(nextModelList);
    if (isNew && !sessionIdRef.current) {
      const selected = newSessionModelOverrideRef.current;
      if (!d.modelError && selected && !nextModelList.some(item => item.provider === selected.provider && item.id === selected.modelId)) {
        newSessionModelOverrideRef.current = null;
        setNewSessionModel(null);
      }
      const match = d.defaultModel
        ? nextModelList.find((m) => m.id === d.defaultModel?.modelId && m.provider === d.defaultModel?.provider)
        : undefined;
      const displayModel = match ?? nextModelList[0];
      setNewSessionDefaultModel(displayModel ? { provider: displayModel.provider, modelId: displayModel.id } : null);
      // An `enabledModels` pattern may pin a thinking level (`anthropic/*:high`).
      // Like pi, apply it to the model a new session starts with.
      const pinned = displayModel && d.thinkingLevelPins?.[`${displayModel.provider}/${displayModel.id}`];
      if (thinkingLevelOverrideRef.current === null) {
        setThinkingLevel((pinned as ThinkingLevelOption | undefined) ?? "auto");
      }
    }
  }, [isNew, modelsRefreshKey, newSessionCwd, session?.cwd]);

  const handleBuiltinSlashCommand = useCallback(async (text: string): Promise<BuiltinSlashCommandResult> => {
    if (!text.startsWith("/")) return { handled: false };
    const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!match) return { handled: false };

    const [, commandName, rawArgs = ""] = match;
    const args = rawArgs.trim();
    const sid = sessionIdRef.current ?? await ensureNewSession();
    const complete = (result: BuiltinSlashCommandResult): BuiltinSlashCommandResult => {
      if (!result.handled) return result;
      if (result.error) {
        addNotice({ type: "error", message: result.error });
      } else if (result.action !== "openSessionStats") {
        addNotice({ type: "success", message: result.message ?? "Command completed" });
      }
      return result;
    };

    let ownsCompaction = false;
    try {
      switch (commandName) {
        case "compact": {
          if (!sid || isCompacting || manualCompactionPendingRef.current) return complete({ handled: true, error: "No active session to compact" });
          ownsCompaction = true;
          manualCompactionPendingRef.current = true;
          setIsCompacting(true);
          setCompactionStartedAt(null);
          setCompactError(null);
          setCompactResult(null);
          const streamReady = await observeEventStreamNonBlocking(
            ensureEventsConnected,
            sid,
            () => viewMountedRef.current && sessionIdRef.current === sid,
          );
          if (!streamReady && viewMountedRef.current && sessionIdRef.current === sid) {
            void ensureEventsConnected(sid).catch(() => {});
          }
          const result = await sendAgentCommand<CompactCommandResult>(sid, {
            type: "compact",
            ...(args ? { customInstructions: args } : {}),
          });
          setCompactResult(readCompactResult(result, "manual"));
          if (sessionIdRef.current === sid) {
            setContextUsage(null);
            if (await loadSession(sid, true, true)) promoteNewSession();
          }
          return complete({ handled: true, message: "Compacted context" });
        }

        case "reload": {
          if (!sid) return complete({ handled: true, error: "No active session to reload" });
          await sendAgentCommand(sid, { type: "reload" });
          const [, , , refreshedCapabilities] = await Promise.all([
            loadSession(sid, false, true),
            loadSlashCommands(),
            loadModels(),
            sendAgentCommand<SessionCapabilitiesState>(sid, { type: "get_capabilities" }),
          ]);
          setCapabilities(refreshedCapabilities);
          return complete({ handled: true, message: "Reloaded session resources" });
        }

        case "name": {
          if (!sid) return complete({ handled: true, error: "No active session to name" });
          if (!args) return complete({ handled: true, error: "Usage: /name <name>" });
          await sendAgentCommand(sid, { type: "set_session_name", name: args });
          if (await loadSession(sid)) promoteNewSession();
          return complete({ handled: true, message: `Session renamed to ${args}` });
        }

        case "session": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          const sequence = ++statsRefreshSequence.current;
          const runId = promptRunIdRef.current;
          const response = await fetch(`/api/sessions/${encodeURIComponent(sid)}/stats`);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const stats = await response.json() as SessionStatsInfo;
          if (sessionIdRef.current === sid && promptRunIdRef.current === runId && sequence === statsRefreshSequence.current) {
            setSessionStatsOverride(stats);
          }
          onSessionStatsPanelOpen?.();
          return complete({ handled: true, action: "openSessionStats" });
        }

        case "copy": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          const data = await sendAgentCommand<LastAssistantTextResponse>(sid, { type: "get_last_assistant_text" });
          const textToCopy = data?.text ?? "";
          if (!textToCopy) return complete({ handled: true, error: "No assistant message to copy" });
          await navigator.clipboard.writeText(textToCopy);
          return complete({ handled: true, message: "Copied last assistant message" });
        }

        default:
          return { handled: false };
      }
    } catch (e) {
      return complete({ handled: true, error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (ownsCompaction) {
        manualCompactionPendingRef.current = false;
        setIsCompacting(false);
        setCompactionStartedAt(null);
        if (!agentRunningRef.current && !bashRunningRef.current) closeEvents();
      }
    }
  }, [addNotice, closeEvents, ensureEventsConnected, ensureNewSession, isCompacting, loadModels, loadSession, loadSlashCommands, promoteNewSession, onSessionStatsPanelOpen]);

  // Queued (undelivered) messages live in the queue panel only; the chat gets
  // the real user message when pi delivers it (user message_end event). An
  // optimistic chat bubble here would duplicate the queue panel and turn into
  // a ghost message if the queue is recalled.
  const handleSteer = useCallback(async (message: string, images?: AttachedImage[]) => {
    const sid = sessionIdRef.current;
    if (!sid) return false;
    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    setQueuedMessages((current) => appendQueuedMessage(current, "steering", message));
    try {
      await sendAgentCommand(sid, {
        type: "steer",
        uiLocale: locale,
        message,
        ...(piImages?.length ? { images: piImages } : {}),
      });
      return true;
    } catch (e) {
      if (sessionIdRef.current === sid) setQueuedMessages((current) => removeLastQueuedMessage(current, "steering", message));
      console.error("Failed to steer:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }, [addNotice, locale]);

  const handlePromptWithStreamingBehavior = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
  ) => {
    const sid = sessionIdRef.current;
    if (!sid) return false;
    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    const queueKind = behavior === "steer" ? "steering" : "followUp";
    setQueuedMessages((current) => appendQueuedMessage(current, queueKind, message));
    try {
      await sendAgentCommand(sid, {
        type: "prompt",
        uiLocale: locale,
        message,
        streamingBehavior: behavior,
        ...(piImages?.length ? { images: piImages } : {}),
      });
      return true;
    } catch (e) {
      if (sessionIdRef.current === sid) setQueuedMessages((current) => removeLastQueuedMessage(current, queueKind, message));
      console.error("Failed to queue prompt:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }, [addNotice, locale]);

  const handleFollowUp = useCallback(async (message: string, images?: AttachedImage[]) => {
    const sid = sessionIdRef.current;
    if (!sid) return false;
    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    setQueuedMessages((current) => appendQueuedMessage(current, "followUp", message));
    try {
      await sendAgentCommand(sid, {
        type: "follow_up",
        uiLocale: locale,
        message,
        ...(piImages?.length ? { images: piImages } : {}),
      });
      return true;
    } catch (e) {
      if (sessionIdRef.current === sid) setQueuedMessages((current) => removeLastQueuedMessage(current, "followUp", message));
      console.error("Failed to follow up:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }, [addNotice, locale]);

  const handleAbortCompaction = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "abort_compaction" });
    } catch (e) {
      console.error("Failed to abort compaction:", e);
    }
  }, []);

  const handlePendingInputAction = useCallback(async (inputId: string, action: "queue" | "delete") => {
    const sid = sessionIdRef.current;
    if (!sid) throw new Error("Session unavailable");
    await sendAgentCommand(sid, { type: "pending_input_action", inputId, action });
  }, []);

  const handleRecallQueue = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      // The server persists each full message as a paused queue entry before
      // clearing SDK input. Command SSE/polling restores even a lost HTTP reply.
      await sendAgentCommand(sid, { type: "recall_queued_inputs" });
    } catch (e) {
      console.error("Failed to recall queued messages:", e);
      addNotice({ type: "error", message: "Failed to recall queued messages" });
    }
  }, [addNotice]);

  const handleThinkingLevelChange = useCallback(async (level: ThinkingLevelOption) => {
    setThinkingLevel(level);
    if (isNew && !sessionIdRef.current) {
      thinkingLevelOverrideRef.current = level === "auto" ? null : level;
    }
    if (level === "auto") return; // "auto" leaves pi's current setting untouched
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "set_thinking_level", level });
    } catch (e) {
      console.error("Failed to set thinking level:", e);
    }
  }, [isNew]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    ignoreProgrammaticScrollUntilRef.current = Date.now() + PROGRAMMATIC_SCROLL_IGNORE_MS;
    const container = scrollContainerRef.current;
    liveTailPinnedScrollTopRef.current = null;
    setLiveTailPinnedScrollTop(container, null);
    if (!container || container.clientHeight === 0) return;
    // The live-tail spacer is a scrolling aid, not message content, so jumping
    // to the container bottom would land on a blank viewport. Scroll to the
    // real content bottom instead: the last message sits at the viewport
    // bottom, and when the conversation is shorter than the viewport the
    // content stays pinned to the top (max(0, …)).
    const top = Math.max(0, measureChatContentScrollHeight(container) - container.clientHeight);
    container.dispatchEvent(new Event(CHAT_TAIL_SPACER_SYNC_EVENT));
    container.scrollTo({
      top,
      behavior,
    });
  }, []);

  const stopInitialBottomPin = useCallback(() => {
    initialBottomPinCleanupRef.current?.();
  }, []);

  const pauseHistoryFollow = useCallback(() => {
    stopInitialBottomPin();
    completionScrollAllowedRef.current = false;
    liveOutputFollowRef.current = false;
    disclosurePausedFollowRef.current = false;
    liveTailPinnedScrollTopRef.current = null;
    setLiveTailPinnedScrollTop(scrollContainerRef.current, null);
    scrollContainerRef.current?.dispatchEvent(new Event(CHAT_TAIL_SPACER_SYNC_EVENT));
    setLiveOutputFollowPaused(true);
  }, [stopInitialBottomPin]);

  const startInitialBottomPin = useCallback(() => {
    stopInitialBottomPin();
    const container = scrollContainerRef.current;
    if (!container || container.clientHeight === 0) return;

    const stopFollowing = followChatBottom(container, () => scrollToBottom("instant"));
    const cleanup = () => {
      stopFollowing();
      if (initialBottomPinCleanupRef.current === cleanup) {
        initialBottomPinCleanupRef.current = null;
      }
    };
    initialBottomPinCleanupRef.current = cleanup;

  }, [scrollToBottom, stopInitialBottomPin]);

  const handleScrollToBottom = useCallback(() => {
    stopInitialBottomPin();
    completionScrollAllowedRef.current = true;
    liveOutputFollowRef.current = true;
    disclosurePausedFollowRef.current = false;
    setLiveOutputFollowPaused(false);
    startInitialBottomPin();
  }, [startInitialBottomPin, stopInitialBottomPin]);

  const scrollSentPromptToBottom = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container?.clientHeight || container.getClientRects().length === 0) return false;
    stopInitialBottomPin();
    // A hidden chat may already contain a long reply when it becomes visible.
    // Align the conversation tail even if the new user row is above it.
    scrollToBottom("instant");
    return true;
  }, [scrollToBottom, stopInitialBottomPin]);

  const clampLiveTailScroll = useCallback((): boolean => {
    const container = scrollContainerRef.current;
    if (!container || container.clientHeight === 0) return false;
    const spacer = container.querySelector<HTMLElement>("[data-chat-tail-spacer]");
    if (!spacer) {
      liveTailPinnedScrollTopRef.current = null;
      setLiveTailPinnedScrollTop(container, null);
      return false;
    }
    if (!clampLiveTailScrollPosition(container, liveTailPinnedScrollTopRef.current)) return false;
    ignoreProgrammaticScrollUntilRef.current = Date.now() + PROGRAMMATIC_SCROLL_IGNORE_MS;
    return true;
  }, []);

  const retryPendingScrollToUser = useCallback(() => {
    if (!viewVisible || loading || !pendingScrollToUserRef.current) return;
    if (scrollSentPromptToBottom()) {
      pendingScrollToUserRef.current = false;
      initialScrollDoneRef.current = true;
    }
  }, [viewVisible, loading, scrollSentPromptToBottom]);

  const markUserScrollIntent = useCallback((event: Event) => {
    const container = scrollContainerRef.current;
    if (!viewVisible || !container) return;
    const target = event.target instanceof Element ? event.target : null;
    const isRail = isChatScrollRailTarget(container, target);
    const isConversationViewport = container.contains(target) || isRail;
    let direction = 0;
    if (event instanceof KeyboardEvent) {
      if (!isConversationViewport && target !== document.body && target !== document.documentElement) return;
      direction = getChatScrollKeyDirection(event);
      if (!direction || (!isRail && nestedChatCanScroll(container, target, direction))) return;
    } else if (!isConversationViewport) {
      // Opening a side panel changes wrapping, but is not a request to scroll
      // the conversation. Keep its bottom anchor through those layout changes.
      return;
    } else if (event instanceof WheelEvent) {
      direction = getChatWheelDirection(container, event);
      if (!direction) return;
    } else if (event instanceof TouchEvent) {
      const previousY = touchScrollYRef.current;
      const currentY = event.touches[0]?.clientY ?? null;
      touchScrollYRef.current = currentY;
      if (event.type === "touchmove" && previousY !== null && currentY !== null) {
        direction = Math.sign(previousY - currentY);
        if (!direction || nestedChatCanScroll(container, target, direction)) return;
      }
    } else if (isRail && event instanceof PointerEvent && event.button === 0) {
      // Dragging the custom rail explicitly takes control of the viewport.
      direction = -1;
    }
    if (direction > 0 && !isRail) {
      const maxContentScrollTop = Math.max(0, measureChatContentScrollHeight(container) - container.clientHeight);
      if (maxContentScrollTop - container.scrollTop <= 8) return;
    }
    stopInitialBottomPin();
    userScrollIntentUntilRef.current = Date.now() + USER_SCROLL_INTENT_MS;
    if (!direction || (!agentRunningRef.current && !bashRunningRef.current)) return;
    if (direction < 0) {
      disclosurePausedFollowRef.current = false;
      ignoreProgrammaticScrollUntilRef.current = 0;
    }
    completionScrollAllowedRef.current = false;
    if (liveOutputAutoScrollEnabled) {
      liveOutputFollowRef.current = false;
      setLiveOutputFollowPaused(true);
    }
  }, [viewVisible, liveOutputAutoScrollEnabled, stopInitialBottomPin]);

  const handleScrollPositionChange = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!viewVisible || !container) return;
    if (clampLiveTailScroll()) return;
    if (!agentRunningRef.current && !bashRunningRef.current) return;
    if (Date.now() < ignoreProgrammaticScrollUntilRef.current) return;
    if (Date.now() > userScrollIntentUntilRef.current) return;
    if (measureChatContentScrollHeight(container) - container.clientHeight - container.scrollTop <= 8) return;
    completionScrollAllowedRef.current = false;
    if (liveOutputAutoScrollEnabled) {
      liveOutputFollowRef.current = false;
      setLiveOutputFollowPaused(true);
    }
  }, [viewVisible, clampLiveTailScroll, liveOutputAutoScrollEnabled]);

  // Load session on mount
  useEffect(() => {
    viewMountedRef.current = true;
    let disposed = false;
    if (session) {
      sessionIdRef.current = session.id;
      const observeRuntime = ({ running, state }: ChatRuntimeResponse) => {
        if (disposed || !running || !state) return;
        setIsCompacting(Boolean(state.isCompacting));
        setCompactionStartedAt(state.isCompacting ? state.compactionStartedAt ?? null : null);
        if (state.runtime !== "idle") restoreStatusClock(state);
        if (state.isStreaming || state.isPromptRunning || state.runtime === "running" || state.runtime === "stopping") {
          agentRunningRef.current = true;
          setAgentRunning(true);
          setAgentPhase(state.runtime === "stopping" ? { kind: "stopping" }
            : state.activeTools?.length ? { kind: "running_tools", tools: state.activeTools }
              : state.statusPhaseKind === "agent" ? null
                : state.isStreaming ? { kind: "waiting_model" } : { kind: "running_command" });
          dispatch({ type: "resume" });
          if (!eventSourceRef.current) void connectEvents(session.id);
          if (!state.isStreaming && state.isPromptRunning) void waitForPromptSettlement(session.id);
        } else if (state.isCompacting && !eventSourceRef.current) {
          void connectEvents(session.id);
        }
        if (state.isBashRunning) {
          bashRunningRef.current = true;
          setBashRunning(true);
          void waitForBashSettlement(session.id);
        }
      };
      loadSession(session.id, initialSessionData === null || sessionLoadAttempt > 0, true, session, observeRuntime).then((agentState) => {
        if (disposed) return;
        setSessionHydrating(false);
        const liveRuntime = agentState?.state;
        if (initiallyRunning && agentState && !liveRuntime?.isStreaming && !liveRuntime?.isPromptRunning && liveRuntime?.runtime !== "running" && liveRuntime?.runtime !== "stopping") {
          agentRunningRef.current = false;
          setAgentRunning(false);
          dispatch({ type: "end" });
        }
      });
    } else if (newSessionCwd) {
      const initialRun = promptRunIdRef.current;
      void readPendingPrompts(`new:${newSessionCwd}`).then((pending) => {
        if (disposed || promptRunIdRef.current !== initialRun || sessionIdRef.current) return;
        const recovered = mergePendingPrompts([], [], pending);
        setMessages(recovered.messages);
        setEntryIds(recovered.entryIds);
      }).catch((error) => { if (!disposed) setError(String(error)); });
    }
    return () => {
      viewMountedRef.current = false;
      disposed = true;
      bashRecoveryIdRef.current += 1;
      sessionLoadAbortRef.current?.abort();
      sessionLoadAbortRef.current = null;
      if (session) cancelPendingSessionPrefetch(session.id);
      closeEvents(true, "unmount");
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionLoadAttempt]);

  useDirectModelChanges({ sessionIdRef, agentRunningRef, sessionLoadAbortRef, setCurrentModelOverride, loadSession });

  useEffect(() => {
    onSystemPromptChange?.(systemPrompt);
  }, [systemPrompt, onSystemPromptChange]);

  useEffect(() => {
    if (!onBranchDataChange) return;
    onBranchDataChange(data?.tree ?? [], activeLeafId, handleLeafChange);
  }, [data?.tree, activeLeafId, handleLeafChange, onBranchDataChange]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      markUserScrollIntent(event);
      const container = scrollContainerRef.current;
      if (viewVisible && container) {
        scrollLiveTailKey(container, event, liveTailPinnedScrollTopRef.current);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    // Capture the custom rail before its drag handler stops propagation, and
    // capture wheel input on the rail before it scrolls the chat viewport.
    window.addEventListener("pointerdown", markUserScrollIntent, { capture: true, passive: true });
    window.addEventListener("wheel", markUserScrollIntent, { capture: true, passive: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", markUserScrollIntent, true);
      window.removeEventListener("wheel", markUserScrollIntent, true);
    };
  }, [markUserScrollIntent, viewVisible]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const onWheel = (event: WheelEvent) => {
      scrollLiveTailWheel(container, event, liveTailPinnedScrollTopRef.current);
    };
    const onDisclosureScroll = () => {
      ignoreProgrammaticScrollUntilRef.current = Date.now() + PROGRAMMATIC_SCROLL_IGNORE_MS;
    };
    const onDisclosureToggle = () => {
      const wasFollowing = liveOutputFollowRef.current
        && liveOutputAutoScrollEnabled
        && (agentRunningRef.current || bashRunningRef.current);
      stopInitialBottomPin();
      completionScrollAllowedRef.current = false;
      liveOutputFollowRef.current = false;
      setLiveOutputFollowPaused(true);
      ignoreProgrammaticScrollUntilRef.current = Date.now() + PROGRAMMATIC_SCROLL_IGNORE_MS;
      // Remember that follow was only paused to inspect a disclosure so
      // collapsing back at the bottom can seamlessly resume live following.
      if (wasFollowing) disclosurePausedFollowRef.current = true;
    };
    const onDisclosureSettle = (event: Event) => {
      ignoreProgrammaticScrollUntilRef.current = Date.now() + PROGRAMMATIC_SCROLL_IGNORE_MS;
      clampLiveTailScroll();
      const detail = (event as CustomEvent<ChatDisclosureSettleDetail>).detail;
      if (
        detail?.direction !== "collapse"
        || !disclosurePausedFollowRef.current
        || !liveOutputAutoScrollEnabled
        || (!agentRunningRef.current && !bashRunningRef.current)
      ) return;
      const contentHeight = measureChatContentScrollHeight(container);
      const maxContentScrollTop = Math.max(0, contentHeight - container.clientHeight);
      if (maxContentScrollTop - container.scrollTop <= 48) {
        disclosurePausedFollowRef.current = false;
        liveOutputFollowRef.current = true;
        completionScrollAllowedRef.current = true;
        setLiveOutputFollowPaused(false);
        container.dispatchEvent(new Event(CHAT_BOTTOM_FOLLOW_EVENT));
        container.dispatchEvent(new Event(CHAT_TAIL_SPACER_SYNC_EVENT));
      }
    };
    container.addEventListener(CHAT_DISCLOSURE_SCROLL_EVENT, onDisclosureScroll);
    container.addEventListener(CHAT_DISCLOSURE_TOGGLE_EVENT, onDisclosureToggle);
    container.addEventListener(CHAT_DISCLOSURE_SETTLE_EVENT, onDisclosureSettle);
    container.addEventListener("wheel", onWheel, { passive: false });
    container.addEventListener("touchstart", markUserScrollIntent, { passive: true });
    container.addEventListener("touchmove", markUserScrollIntent, { passive: true });
    container.addEventListener("scroll", handleScrollPositionChange, { passive: true });
    return () => {
      container.removeEventListener(CHAT_DISCLOSURE_SCROLL_EVENT, onDisclosureScroll);
      container.removeEventListener(CHAT_DISCLOSURE_TOGGLE_EVENT, onDisclosureToggle);
      container.removeEventListener(CHAT_DISCLOSURE_SETTLE_EVENT, onDisclosureSettle);
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("touchstart", markUserScrollIntent);
      container.removeEventListener("touchmove", markUserScrollIntent);
      container.removeEventListener("scroll", handleScrollPositionChange);
    };
  }, [messages.length, loading, handleScrollPositionChange, markUserScrollIntent, clampLiveTailScroll, liveOutputAutoScrollEnabled, stopInitialBottomPin]);

  useLayoutEffect(() => {
    if (agentRunning) return;
    liveTailPinnedScrollTopRef.current = null;
    disclosurePausedFollowRef.current = false;
    setLiveTailPinnedScrollTop(scrollContainerRef.current, null);
  }, [agentRunning]);

  useEffect(() => stopInitialBottomPin, [stopInitialBottomPin]);

  useLayoutEffect(() => {
    if (!viewVisible || !liveOutputAutoScrollEnabled || (!agentRunning && !bashRunning) || loading) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    const isFollowingLiveOutput = () => {
      if (!liveOutputFollowRef.current || pendingScrollToUserRef.current) return false;
      const promptTop = liveTailPinnedScrollTopRef.current;
      // Keep the sent prompt in place until the reply reaches its viewport edge.
      return promptTop === null || measureChatContentScrollHeight(container) > promptTop + container.clientHeight + 0.5;
    };
    const stopObservingLayout = observeChatBottomLayout(
      container,
      () => scrollToBottom("instant"),
      isFollowingLiveOutput,
    );
    if (isFollowingLiveOutput()) scrollToBottom("instant");
    return stopObservingLayout;
  }, [viewVisible, agentRunning, bashRunning, liveOutputAutoScrollEnabled, loading, scrollToBottom]);

  useLayoutEffect(() => {
    // Loading may publish the message array before the loading shell is
    // replaced by the scroll container. Do not consume the one-shot initial
    // scroll until that container is mounted, otherwise switching sessions
    // can leave the newly selected conversation at the top.
    if (!viewVisible || loading || messages.length === 0) return;
    if (!scrollContainerRef.current?.clientHeight) return;
    // Revealing an unchanged idle chat is not a completion event. Keep the
    // reader's position, but reconcile a run that finished while hidden.
    const previous = lastScrollUpdateRef.current;
    const changed = !previous || previous.count !== messages.length || previous.running !== agentRunning
      || previous.autoScroll !== liveOutputAutoScrollEnabled;
    lastScrollUpdateRef.current = { count: messages.length, running: agentRunning, autoScroll: liveOutputAutoScrollEnabled };

    if (pendingScrollToUserRef.current) {
      retryPendingScrollToUser();
    } else if (!initialScrollDoneRef.current) {
      initialScrollDoneRef.current = true;
      startInitialBottomPin();
    } else if (changed && !agentRunningRef.current && !bashRunningRef.current && completionScrollAllowedRef.current && liveOutputAutoScrollEnabled) {
      scrollToBottom("smooth");
    }
  }, [viewVisible, messages.length, agentRunning, liveOutputAutoScrollEnabled, loading, scrollToBottom, retryPendingScrollToUser, startInitialBottomPin]);

  // Load model list
  useEffect(() => {
    const controller = new AbortController();
    loadModels(controller.signal).catch((e) => {
      if (controller.signal.aborted) return;
      setModelError(e instanceof Error ? e.message : String(e));
    });
    return () => controller.abort();
  }, [loadModels]);

  // Refresh model catalog when a provider is renamed or removed from Settings
  // (covers side-chat and other sessions without an explicit modelsRefreshKey).
  useEffect(() => {
    let activeController: AbortController | null = null;
    const onProviderNamesChanged = () => {
      activeController?.abort();
      activeController = new AbortController();
      loadModels(activeController.signal, true).catch(() => {
        // Keep the last usable catalog on transient refresh failures.
      });
    };
    window.addEventListener(MODEL_PROVIDER_NAMES_CHANGED, onProviderNamesChanged);
    return () => {
      window.removeEventListener(MODEL_PROVIDER_NAMES_CHANGED, onProviderNamesChanged);
      activeController?.abort();
    };
  }, [loadModels]);

  // A file edited outside Settings produces no refresh notification. Recheck
  // errors until the config recovers, without touching the running session.
  useEffect(() => {
    if (!modelError) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let loading = false;
    const retry = async () => {
      clearTimeout(timer);
      if (controller.signal.aborted || loading) return;
      if (document.visibilityState === "visible") {
        loading = true;
        try {
          await loadModels(controller.signal, true);
        } catch {
          // Keep the last actionable error until a successful response.
        } finally {
          loading = false;
        }
      }
      if (!controller.signal.aborted) timer = setTimeout(retry, 5_000);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void retry();
    };
    timer = setTimeout(retry, 5_000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
    };
  }, [modelError, loadModels, modelsRefreshKey]);

  // Model/runtime errors are actionable when they first appear, but a failed
  // model switch (for example to a model whose context window is too small)
  // must not leave the composer blocked by a permanent banner.
  useEffect(() => {
    if (!modelError) return;
    const timer = setTimeout(() => setModelError(null), MODEL_ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [modelError]);

  useEffect(() => {
    if (!compactResult) return;
    const t = setTimeout(() => setCompactResult(null), 6000);
    return () => clearTimeout(t);
  }, [compactResult]);

  useEffect(() => {
    if (!compactError) return;
    const timer = setTimeout(() => setCompactError(null), COMPACT_ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [compactError]);

  useEffect(() => {
    if (noticeState.visible.length === 0) return;
    const exiting = noticeState.visible.find((notice) => notice.exiting);
    if (exiting) {
      const t = setTimeout(() => {
        dispatchNotice({ type: "remove", id: exiting.id });
      }, NOTICE_EXIT_ANIMATION_MS);
      return () => clearTimeout(t);
    }
    const oldest = noticeState.visible[0];
    if (!oldest) return;
    const t = setTimeout(() => {
      dispatchNotice({ type: "mark_oldest_exiting" });
    }, NOTICE_VISIBLE_MS);
    return () => clearTimeout(t);
  }, [noticeState.visible]);

  return {
    // State
    toolPermission, permissionSaving, handleToolPermission, toolReviews,
    nestedCallsStore, data, loadSession, setPageTimingIds, loading, sessionHydrating, error, retrySessionLoad, activeLeafId, messages, entryIds, modelChanges, streamState, replyHistorySettling,
    agentRunning, backgroundSubagents, modelNames, modelList, modelError, modelThinkingLevels, modelThinkingLevelMaps, newSessionModel, thinkingLevel,
    retryInfo, contextUsage: effectiveContextUsage, systemPrompt, systemPromptBinding, systemPromptSelection, systemPromptSaving, forkingEntryId,
    isCompacting, compactionStartedAt, compactError, compactResult, currentModel, displayModel, sessionStats,
    slashCommands, slashCommandsLoading, slashCommandsError, commandCatalog, chatCommands, queuedMessages, capabilities, capabilitiesSaving,
    liveOutputFollowPaused: liveOutputAutoScrollEnabled && agentRunning && liveOutputFollowPaused,
    notices: noticeState.visible, extensionDialog, extensionCustomUi, extensionStatuses, extensionWidgets, respondToExtensionUi, sendExtensionCustomInput, liveWorkflowSnapshot, liveWorkflowCorrupt, sessionBundle,
    isAutoModelSelection: isNew && displayModel === null,
    agentPhase,
    interruptedRunId: cancelledPromptRunIdRef.current,
    runInterruption,
    isNew,
    // Refs
    sessionIdRef, eventSourceRef, messagesEndRef, scrollContainerRef, activityClockRef, statusClock, connectActionEvents,
    lastUserMsgRef, pendingScrollToUserRef, initialScrollDoneRef, liveTailPinnedScrollTopRef, retryPendingScrollToUser,
    // Actions
    handleSend, handleResumeInterrupted, handleDismissInterruption, handleAbort, handleWorkflowAction, handleFork, handleBranch, handleNavigate, handleRewindRecovery, handleModelChange, handleDeleteMessage, deletingMessage,
    handleScrollToBottom, pauseHistoryFollow,
    switchHistoryBranch, forkHistoryQuestion,
    handleCompact, handleDismissCompactError, handleDismissCompactResult, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior, handleAbortCompaction,
    handleRecallQueue, handlePendingInputAction,
    handleBuiltinSlashCommand,
    handleThinkingLevelChange, handleCapabilitySelection, handleSystemPromptSelection, loadSlashCommands, setActiveLeafId, setData, setMessages,
    dispatch, setAgentRunning, setForkingEntryId,
    bashRunning, pendingBash,
    // Subscriptions
    handleAgentEventRef,
  };
}
