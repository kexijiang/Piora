import type { BrowserUserWaitSnapshot, BrowserUserWaitStatus } from "../browser-user-wait";
import type { BrowserWaitPurpose } from "../browser-wait-policy";
import type { ChatCommandView } from "../chat-command-types";
import type { ResponseTaskTiming } from "../response-task-timing";
import type { TaskTiming } from "../task-timing";
import type { AgentMessage } from "../types";
import type { ToolPermissionState } from "../tool-permission-policy";
import type { ToolReviewRecord } from "../tool-review-types";
import type { WorkflowSnapshot, WorkflowStateStatus } from "../workflow-types";

export const MAX_CHAT_TIMING_IDS = 80;

export function chatTimingPromptIds(messages: readonly AgentMessage[]): string[] {
  const ids = new Set<string>();
  for (let i = messages.length - 1; i >= 0 && ids.size < MAX_CHAT_TIMING_IDS; i--) {
    const message = messages[i];
    if (message.role === "user" && message.clientPromptId && message.clientPromptId.length <= 512) ids.add(message.clientPromptId);
  }
  return [...ids].reverse();
}

export interface BrowserWaitState {
  wait: BrowserUserWaitSnapshot | null;
  outcome?: { toolCallId: string; status: BrowserUserWaitStatus; endedAt: number; purpose?: BrowserWaitPurpose } | null;
}

export interface SessionCommandSnapshot {
  items: ChatCommandView[];
  nextOffset: number | null;
  taskTiming: TaskTiming | null;
}

export interface ChatStateBundle<TState = unknown> {
  sessionId: string;
  running: boolean;
  state?: TState;
  workflowSnapshot?: WorkflowSnapshot | null;
  workflowStateStatus?: WorkflowStateStatus;
  toolPermission: ToolPermissionState;
  toolReviews: ToolReviewRecord[];
  commandSnapshot: SessionCommandSnapshot;
  taskTimings: ResponseTaskTiming[];
  timingPromptIds: string[];
  browserWait: BrowserWaitState;
}
