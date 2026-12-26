// Types mirrored from pi-mono coding-agent session-manager

export interface SessionHeader {
  type: "session";
  version?: number;
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
}

export interface SessionEntryBase {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
}

export interface TextContent {
  type: "text";
  text: string;
  /** Original content-array position for a clipped historical assistant block. */
  deferredTextIndex?: number;
}

export interface ImageContent {
  type: "image";
  deferredImage?: boolean;
  mimeType?: string;
  bytes?: number;
  source: {
    type: "base64" | "url";
    media_type?: string;
    data?: string;
    url?: string;
  };
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  /** Historical content omitted from the initial response and loaded on demand. */
  deferred?: boolean;
  /** Original content-array index used to retrieve a deferred historical block. */
  deferredBlockIndex?: number;
}

export interface ToolCallContent {
  type: "toolCall";
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
  deferredInput?: boolean;
  deferredByteLength?: number;
  deferredEntryId?: string;
}

export type AssistantContentBlock = TextContent | ImageContent | ThinkingContent | ToolCallContent;

interface DeferredHistoryContent {
  deferredContent?: boolean;
  deferredByteLength?: number;
  deferredEntryId?: string;
}

export interface UserMessage extends DeferredHistoryContent {
  role: "user";
  content: string | (TextContent | ImageContent)[];
  timestamp?: number;
  deferredLineCount?: number;
  /** Local-only delivery error for an optimistic message; never persisted to Pi. */
  sendError?: string;
  sendErrorCode?: string;
  sendErrorDetails?: Record<string, unknown>;
  sendUnconfirmed?: boolean;
  /** Derived only for a local recovery row with an exact durable queue receipt. */
  queueDelivery?: "paused" | "queued";
  /** Stable delivery identity persisted with the SDK user message. */
  clientPromptId?: string;
  commandSubmission?: boolean;
  /** Local recovery includes complete file material, not just the display preview. */
  recoveryDraft?: import("./draft-store").ChatDraft;
}

export interface AssistantMessage extends DeferredHistoryContent {
  role: "assistant";
  /** A differing upstream identity is diagnostic only, never a session selection. */
  providerModelId?: string;
  /** Display-only count for consecutive empty rate-limit responses. */
  rpmCount?: number;
  deferredAssistantBlocks?: boolean;
  /** Live server estimate, independent of the currently mounted chat view. */
  streamingMetrics?: import("./streaming-metrics").StreamingMetrics;
  content: AssistantContentBlock[];
  model: string;
  provider: string;
  stopReason?: string;
  errorMessage?: string;
  timestamp?: number;
  usage?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    /** Provider-native total for the latest request, when available. */
    totalTokens?: number;
    cost: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      total: number;
    };
  };
}

export interface ToolResultMessage extends DeferredHistoryContent {
  deferredPayload?: boolean;
  nestedCalls?: import("./nested-tool-calls").NestedCallsSnapshot;
  role: "toolResult";
  /** Execution time measured by the SDK, when available. */
  durationMs?: number;
  /** Transient output snapshot; never persisted to session history. */
  isStreaming?: boolean;
  toolCallId: string;
  toolName?: string;
  content: (TextContent | ImageContent)[];
  isError?: boolean;
  details?: unknown;
  timestamp?: number;
}

export interface CustomMessage extends DeferredHistoryContent {
  role: "custom";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  display: boolean;
  details?: unknown;
  timestamp?: number;
}

export interface BashExecutionMessage extends DeferredHistoryContent {
  role: "bashExecution";
  command: string;
  output: string;
  exitCode?: number;
  cancelled?: boolean;
  truncated?: boolean;
  fullOutputPath?: string;
  excludeFromContext?: boolean;
  timestamp?: number;
}

export type AgentMessage = (UserMessage | AssistantMessage | ToolResultMessage | CustomMessage | BashExecutionMessage) & { followsDeletedPrompt?: boolean };

export type ExtensionUiRequest =
  | {
      type: "extension_ui_request";
      id: string;
      method: "close";
      reason: "answered" | "cancelled" | "timeout";
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "request_user_input";
      title: string;
      description?: string;
      questions: import("./user-input").UserInputQuestion[];
      timeout?: number;
      expiresAt?: number;
      snoozed?: boolean;
      paused?: boolean;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "request_user_input_state";
      snoozed: boolean;
      paused: boolean;
      expiresAt?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "select";
      title: string;
      options: string[];
      timeout?: number;
      expiresAt?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "confirm";
      toolApproval?: boolean;
      title: string;
      message: string;
      timeout?: number;
      expiresAt?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "input";
      title: string;
      placeholder?: string;
      timeout?: number;
      expiresAt?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "editor";
      title: string;
      prefill?: string;
      timeout?: number;
      expiresAt?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "notify";
      message: string;
      notifyType?: "info" | "warning" | "error";
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "setStatus";
      statusKey: string;
      statusText?: string;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "setWidget";
      widgetKey: string;
      widgetLines?: string[];
      widgetPlacement?: "aboveEditor" | "belowEditor";
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "setTitle";
      title: string;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "set_editor_text";
      text: string;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "custom";
      lines: string[];
      closed?: boolean;
    };

export type ExtensionUiResponse =
  | { type: "extension_ui_response"; id: string; value: string }
  | { type: "extension_ui_response"; id: string; confirmed: boolean }
  | { type: "extension_ui_response"; id: string; answers: import("./user-input").UserInputAnswers }
  | { type: "extension_ui_response"; id: string; cancelled: true };

export interface ExtensionStatusItem {
  key: string;
  text: string;
}

export interface ExtensionWidgetItem {
  key: string;
  lines: string[];
  placement: "aboveEditor" | "belowEditor";
}

export interface SessionMessageEntry extends SessionEntryBase {
  type: "message";
  message: AgentMessage;
}

export interface ThinkingLevelChangeEntry extends SessionEntryBase {
  type: "thinking_level_change";
  thinkingLevel: string;
}

export interface ModelChangeEntry extends SessionEntryBase {
  type: "model_change";
  provider: string;
  modelId: string;
}

export interface CompactionEntry extends SessionEntryBase {
  type: "compaction";
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  details?: unknown;
  fromHook?: boolean;
}

export interface BranchSummaryEntry extends SessionEntryBase {
  type: "branch_summary";
  fromId: string;
  summary: string;
  details?: unknown;
  fromHook?: boolean;
}

export interface CustomEntry extends SessionEntryBase {
  type: "custom";
  customType: string;
  data?: unknown;
}

export interface CustomMessageEntry extends SessionEntryBase {
  type: "custom_message";
  customType: string;
  content: string | (TextContent | ImageContent)[];
  details?: unknown;
  display: boolean;
}

export interface LabelEntry extends SessionEntryBase {
  type: "label";
  targetId: string;
  label: string | undefined;
}

export interface SessionInfoEntry extends SessionEntryBase {
  type: "session_info";
  name?: string;
}

export type SessionEntry =
  | SessionMessageEntry
  | ThinkingLevelChangeEntry
  | ModelChangeEntry
  | CompactionEntry
  | BranchSummaryEntry
  | CustomEntry
  | CustomMessageEntry
  | import("@earendil-works/pi-coding-agent").ContextEditEntry
  | Extract<import("@earendil-works/pi-coding-agent").SessionEntry, { type: "usage" }>
  | LabelEntry
  | SessionInfoEntry;

export type FileEntry = SessionHeader | SessionEntry;

export interface SessionTreeNode {
  entry: SessionEntry;
  children: SessionTreeNode[];
  label?: string;
  compressedEntryIds?: string[];
}

export interface SessionInfo {
  /** Present only on a private conversation with a saved assistant. */
  identity?: import("./identities/types").IdentityBadge;
  path: string;
  id: string;
  cwd: string;
  name?: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
  parentSessionId?: string; // set if this session was forked from another
  /** Main repo root shared by all worktrees of this cwd (cwd itself for non-git dirs).
   *  Always set by the server; optional because the client builds transient
   *  SessionInfo objects before the first refresh. Fall back to cwd. */
  projectRoot?: string;
  /** Branch name when cwd is a linked git worktree (not the main checkout) */
  worktreeBranch?: string;
  /** Main checkout branch for the sidebar. Linked checkouts use worktreeBranch. */
  mainBranch?: string;
  /** Piora-managed conversation with no user project attached. */
  projectless?: boolean;
  /** The session was created for a project automation run. */
  scheduledSession?: boolean;
}

export interface SessionContext {
  modelChanges?: import("./model-change-notices").ModelChangeNotice[];
  messages: AgentMessage[];
  entryIds: string[]; // parallel to messages — the session entry id for each message
  thinkingLevel: string;
  model: { provider: string; modelId: string } | null;
}
