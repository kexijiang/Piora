import type { FileEntry, SessionEntry } from "@earendil-works/pi-coding-agent";
import { SIDE_BOUNDARY_CUSTOM_TYPE } from "./side-chat/policy";
import { WORKFLOW_GOAL_CONTINUE_CUSTOM_TYPE, WORKFLOW_INCOMPLETE_RESUME_CUSTOM_TYPE } from "./workflow/goal-continuation";

export const DELETED_MESSAGE_TYPE = "piora-deleted-message";

export function isDeletedUserMessage(entry: { type?: unknown; customType?: unknown; data?: unknown }): boolean {
  if (entry.type !== "custom" || entry.customType !== DELETED_MESSAGE_TYPE) return false;
  const data = entry.data as { deletedUser?: unknown; role?: unknown; clientPromptId?: unknown } | undefined;
  return data?.deletedUser === true || data?.role === "user" || typeof data?.clientPromptId === "string";
}

export function persistedMessagePromptIds(entries: readonly SessionEntry[]): string[] {
  return entries.flatMap(entry => {
    if (entry.type === "message") {
      const message = entry.message as { role: string; clientPromptId?: string };
      return message.role === "user" && message.clientPromptId ? [message.clientPromptId] : [];
    }
    if (entry.type === "custom" && entry.customType === DELETED_MESSAGE_TYPE) {
      const data = entry.data as { clientPromptId?: unknown } | undefined;
      if (typeof data?.clientPromptId === "string") return [data.clientPromptId];
    }
    return [];
  });
}

function isTurnBoundaryEntry(entry: SessionEntry): boolean {
  if (isDeletedUserMessage(entry)) return true;
  if (entry.type === "custom" && entry.customType === DELETED_MESSAGE_TYPE) {
    return (entry.data as { turnBoundary?: boolean } | undefined)?.turnBoundary === true;
  }
  if (entry.type === "custom_message") {
    return entry.customType === SIDE_BOUNDARY_CUSTOM_TYPE
      || entry.customType === WORKFLOW_GOAL_CONTINUE_CUSTOM_TYPE
      || entry.customType === WORKFLOW_INCOMPLETE_RESUME_CUSTOM_TYPE;
  }
  return entry.type === "branch_summary"
    || entry.type === "message" && (entry.message.role === "user" || entry.message.role === "bashExecution");
}

function hasLaterSameTurnAssistant(
  startId: string,
  childrenByParent: ReadonlyMap<string, SessionEntry[]>,
): boolean {
  const pending = [...(childrenByParent.get(startId) ?? [])];
  const visited = new Set<string>();
  for (let current = pending.pop(); current; current = pending.pop()) {
    if (visited.has(current.id) || isTurnBoundaryEntry(current)) continue;
    visited.add(current.id);
    if (current.type === "message" && current.message.role === "assistant") return true;
    for (const child of childrenByParent.get(current.id) ?? []) pending.push(child);
  }
  return false;
}

function collectAssistantDeletes(
  entries: FileEntry[],
  target: Extract<SessionEntry, { type: "message" }>,
  deletedIds: Set<string>,
): void {
  if (target.message.role !== "assistant") return;
  const byId = new Map<string, SessionEntry>();
  const childrenByParent = new Map<string, SessionEntry[]>();
  for (const entry of entries) {
    if (entry.type === "session") continue;
    byId.set(entry.id, entry);
    if (!entry.parentId) continue;
    const children = childrenByParent.get(entry.parentId);
    if (children) children.push(entry);
    else childrenByParent.set(entry.parentId, [entry]);
  }

  const blocks = target.message.content;
  const isReply = !blocks.some(block => block.type === "toolCall")
    && (blocks.some(block => block.type === "text" && block.text.trim())
      || target.message.stopReason === "error" || target.message.stopReason === "aborted");
  if (isReply && !hasLaterSameTurnAssistant(target.id, childrenByParent)) {
    const visited = new Set<string>([target.id]);
    for (let current = target as SessionEntry; current.parentId;) {
      const parent = byId.get(current.parentId);
      if (!parent || visited.has(parent.id) || isTurnBoundaryEntry(parent)) break;
      if (childrenByParent.get(parent.id)?.some(child => child.id !== current.id)) break;
      visited.add(parent.id);
      if (parent.type === "message" && parent.message.role === "assistant") deletedIds.add(parent.id);
      current = parent;
    }
  }

  const deletedToolCalls = new Set<string>();
  for (const id of deletedIds) {
    const entry = byId.get(id);
    if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
    for (const block of entry.message.content) if (block.type === "toolCall") deletedToolCalls.add(block.id);
  }
  if (!deletedToolCalls.size) return;

  // A result belongs to its ancestor call. Keeping the call at a shared fork
  // also keeps its results, and reused tool IDs in later turns remain intact.
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message.role !== "toolResult" || !deletedToolCalls.has(entry.message.toolCallId)) continue;
    const toolCallId = entry.message.toolCallId;
    const visited = new Set<string>();
    for (let parentId = entry.parentId; parentId && !visited.has(parentId);) {
      visited.add(parentId);
      const parent = byId.get(parentId);
      if (!parent || isTurnBoundaryEntry(parent)) break;
      if (parent.type === "message" && parent.message.role === "assistant") {
        if (deletedIds.has(parent.id) && parent.message.content.some(block => block.type === "toolCall" && block.id === toolCallId)) {
          deletedIds.add(entry.id);
        }
        break;
      }
      parentId = parent.parentId;
    }
  }
}

/** Erase payloads while retaining tree IDs, parents and compaction boundaries. */
export function deleteSessionMessageEntries(entries: FileEntry[], entryId: string) {
  const target = entries.find(entry => entry.type !== "session" && entry.id === entryId) as SessionEntry | undefined;
  if (!target) throw new Error("消息不存在，请刷新后重试。");
  if (target.type === "custom" && target.customType === DELETED_MESSAGE_TYPE) return { entries, deletedIds: [entryId] };
  if (!["message", "custom_message", "compaction", "branch_summary"].includes(target.type)) throw new Error("此记录不是可删除的消息。");
  if (target.type === "message" && target.message.role === "toolResult") throw new Error("请通过对应的模型消息删除工具结果。");
  const deletedIds = new Set([entryId]);

  if (target.type === "message") collectAssistantDeletes(entries, target, deletedIds);
  return {
    entries: entries.map(entry => {
      if (entry.type === "session" || !deletedIds.has(entry.id)) return entry;
      const user = entry.type === "message" && entry.message.role === "user" ? entry.message as { clientPromptId?: string } : undefined;
      const data = user
        ? { deletedUser: true, ...(user.clientPromptId ? { clientPromptId: user.clientPromptId } : {}) }
        : isTurnBoundaryEntry(entry) ? { turnBoundary: true } : undefined;
      return {
        type: "custom", customType: DELETED_MESSAGE_TYPE, id: entry.id, parentId: entry.parentId, timestamp: entry.timestamp,
        ...(data ? { data } : {}),
      } satisfies SessionEntry;
    }),
    deletedIds: [...deletedIds],
  };
}
