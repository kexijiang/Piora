import { mergePendingPrompts, readPendingPrompts } from "./prompt-recovery";
import { boundedChatHistoryQuery } from "./session-index/history-query";
import type { SessionStatsInfo } from "./pi-types";
import type { SessionSystemPromptBinding } from "./system-prompt-types";
import type { SessionContext, SessionInfo, SessionTreeNode } from "./types";
import type { WorkflowSnapshot, WorkflowStateStatus } from "./workflow-types";
import type { SessionContextUsageSeed, SessionHistoryPage, SessionTimelineEntry } from "./session-read-repository";

export interface ChatHistoryResource {
  branched?: boolean;
  context: SessionContext;
  leafId: string | null;
  persistedPromptIds?: string[];
  historyPage?: SessionHistoryPage;
  timeline?: SessionTimelineEntry[];
  timelineComplete?: boolean;
  contextUsageSeed?: SessionContextUsageSeed | null;
}

export interface SessionData extends ChatHistoryResource {
  stats?: SessionStatsInfo;
  sessionId: string;
  filePath: string;
  info?: SessionInfo | null;
  tree: SessionTreeNode[];
  systemPromptBinding?: SessionSystemPromptBinding | null;
  workflowSnapshot?: WorkflowSnapshot | null;
  workflowStateStatus?: WorkflowStateStatus;
}

export interface ChatHistorySnapshot {
  data: SessionData;
  byteLength: number;
  etag: string | null;
}

export async function readChatHistorySnapshot(response: Response, signal?: AbortSignal): Promise<ChatHistorySnapshot> {
  const body = await response.text();
  signal?.throwIfAborted();
  const length = Number(response.headers.get("content-length"));
  return { data: JSON.parse(body), byteLength: length > 0 ? length : body.length, etag: response.headers.get("etag") };
}

export function isSessionChatHistory(data: SessionData, sessionId: string): boolean {
  return Array.isArray(data?.context?.messages)
    && (!data.info?.id || data.info.id === sessionId)
    && (!data.sessionId || data.sessionId === sessionId);
}

export interface ChatHistoryQuery {
  leafId?: string | null;
  around?: string;
  older?: string;
  newer?: string;
  priority?: "prefetch";
}

export function chatHistoryUrl(sessionId: string, query: ChatHistoryQuery = {}): string {
  const params = boundedChatHistoryQuery();
  for (const key of ["leafId", "around", "older", "newer", "priority"] as const) {
    if (query[key]) params.set(key, query[key]);
  }
  const path = "leafId" in query && !query.around ? "/context?" : "?";
  return "/api/sessions/" + encodeURIComponent(sessionId) + path + params;
}

export async function restoreChatHistory(sessionId: string, resource: ChatHistoryResource, signal?: AbortSignal) {
  const { context, leafId, persistedPromptIds } = resource;
  const entryIds = context.entryIds ?? [];
  const pending = await readPendingPrompts(sessionId);
  if (!pending.length) return { messages: context.messages, entryIds, confirmedIds: [] };
  if (persistedPromptIds) return mergePendingPrompts(context.messages, entryIds, pending, persistedPromptIds);
  const retired = new Set<string>();
  const anchors = new Set<string>();
  const displayed = new Set(entryIds);
  for (let offset = 0; offset < pending.length; offset += 128) {
    if (signal?.aborted) throw signal.reason;
    const records = pending.slice(offset, offset + 128);
    const ids = records.map(record => record.id);
    const missing = records.flatMap(record => record.branchAnchorId && !displayed.has(record.branchAnchorId) ? [record.branchAnchorId] : []);
    const response = await fetch("/api/sessions/" + encodeURIComponent(sessionId) + "/receipts", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal,
      body: JSON.stringify({ ids, anchors: [...new Set(missing)], leafId, ...(resource.historyPage ? { includeCompacted: true } : {}) }),
    }).catch(error => {
      if (signal?.aborted) throw error;
      return null;
    });
    if (!response?.ok) continue;
    const result = await response.json() as { persistedPromptIds: string[]; activeAnchorIds: string[] };
    for (const id of result.persistedPromptIds) retired.add(id);
    for (const id of result.activeAnchorIds) anchors.add(id);
  }
  return mergePendingPrompts(context.messages, entryIds, pending, [...retired], [...anchors]);
}
