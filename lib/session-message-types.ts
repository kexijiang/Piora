import type { PersistedTeamExecutionRef, TeamExecutionContext } from "./team-types";
import type { PromptMaterialReference } from "./prompt-material-format";
import type { ChatCommandOperation } from "./chat-command-types";
import type { Locale } from "./i18n/types";

/** Historical journals can still contain the retired remote source. */
export type SessionMessageSourceKind = "ui" | "room" | "remote" | "extension" | "system";
export type SessionDeliveryMode = "next_turn" | "steer";

export interface SessionRoomContext {
  roomId: string;
  messageId: string;
  suppressAutomaticHandoffs?: boolean;
  stopGeneration?: number;
}
export type SessionCommandStatus =
  | "accepted"
  | "queued"
  | "dispatching"
  | "running"
  | "delivered"
  | "completed"
  | "failed"
  | "cancelled"
  | "expired"
  | "interrupted";

export interface SessionMessageImage {
  type: "image";
  data: string;
  mimeType: string;
}
export interface SessionMessageInput {
  /** One-shot cancellation authority. Never recorded or replayed from the journal. */
  interrupt?: { preserveBackground: boolean; runId?: string; submissionId?: string };
  /** Snapshot the sender's UI language before a command can be queued. */
  uiLocale?: Locale;
  /** A user workflow decision is applied only when its durable command is admitted. */
  workflowAction?: import("./workflow-types").WorkflowAction;
  workflow?: import("./workflow-types").WorkflowPromptOptions;
  localFiles?: Array<{ name: string; size: number; path: string }>;
  promptSuffix?: string;
  inputMode?: "text";
  operation?: ChatCommandOperation;
  targetSessionId: string;
  content: string;
  delivery?: SessionDeliveryMode;
  source: Exclude<SessionMessageSourceKind, "remote">;
  roomContext?: SessionRoomContext;
  idempotencyKey: string;
  images?: SessionMessageImage[];
  materials?: PromptMaterialReference[];
  expiresAt?: number;
  teamExecution?: TeamExecutionContext;
  resumeInterrupted?: boolean;
}

export interface SessionCommandRecord {
  /** Keep replacement messages ahead of paused/recovered work even after reload. */
  interruptPriority?: boolean;
  uiLocale?: Locale;
  workflowAction?: import("./workflow-types").WorkflowAction;
  workflow?: import("./workflow-types").WorkflowPromptOptions;
  taskTiming?: import("./task-timing").TaskTiming | null;
  revision?: number;
  queuePaused?: boolean;
  localFiles?: Array<{ name: string; size: number; path: string }>;
  promptSuffix?: string;
  inputMode?: "text";
  operation?: ChatCommandOperation;
  commandId: string;
  idempotencyKey: string;
  targetSessionId: string;
  content: string;
  delivery: SessionDeliveryMode;
  source: SessionMessageSourceKind;
  roomContext?: SessionRoomContext;
  acceptedAt: number;
  queuedAt?: number;
  expiresAt?: number;
  status: SessionCommandStatus;
  runId?: string;
  attachedRunId?: string;
  errorCode?: string;
  errorMessage?: string;
  errorDetails?: Record<string, unknown>;
  images?: SessionMessageImage[];
  materials?: PromptMaterialReference[];
  teamExecution?: PersistedTeamExecutionRef;
  resumeInterrupted?: boolean;
}

export interface DispatchReceipt {
  accepted: true;
  commandId: string;
  sessionId: string;
  status: SessionCommandStatus;
  queuePosition?: number;
  runId?: string;
  attachedRunId?: string;
  idempotent?: boolean;
}

export interface AbortReceipt {
  accepted: true;
  sessionId: string;
  status: "cancelled" | "interrupted" | "idle";
  commandId?: string;
  runId?: string;
  queuedMessages?: { id: string; steering: string[]; followUp: string[] };
}

/** Pending acknowledges an in-process cancellation fence, not a fake submission. */
export interface PromptCancellationReceipt {
  accepted: true;
  sessionId: string;
  status: SessionCommandStatus | "cancellation_pending";
  commandId?: string;
  runId?: string;
  queuedMessages?: { id: string; steering: string[]; followUp: string[] };
}

export interface SessionControlState {
  sessionId: string;
  runtime: "idle" | "running" | "compacting" | "stopping";
  activeCommandId?: string;
  activeRunId?: string;
  queueLength: number;
  attention: "none" | "needs_approval" | "needs_input" | "failed";
  pendingApproval: boolean;
  lastFailureSummary?: string;
}

export interface SessionCommandEvent {
  taskTiming?: import("./task-timing").TaskTiming | null;
  revision?: number;
  queuePaused?: boolean;
  cursor: number;
  type:
    | "prompt_started"
    | "prompt_done"
    | "prompt_error"
    | "command_accepted"
    | "command_queued"
    | "command_dispatching"
    | "command_running"
    | "command_delivered"
    | "command_completed"
    | "command_failed"
    | "command_cancelled"
    | "command_expired"
    | "command_interrupted"
    | "command_progress"
    | "session_state";
  sessionId: string;
  commandId?: string;
  runId?: string;
  attachedRunId?: string;
  status?: SessionCommandStatus;
  timestamp: number;
  errorCode?: string;
  errorMessage?: string;
  errorDetails?: Record<string, unknown>;
  state?: SessionControlState;
  operation?: ChatCommandOperation;
  idempotencyKey?: string;
  acceptedAt?: number;
  source?: SessionMessageSourceKind;
  preview?: string;
}
