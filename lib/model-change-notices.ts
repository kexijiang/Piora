import type { AgentMessage, SessionEntry } from "./types";
import type { TranslationParams } from "./i18n/types";
import type { ChatHistoryRow } from "./chat-history";

export interface ModelIdentity { provider: string; modelId: string }
export interface ModelFallbackNotice {
  from: string;
  to: string;
  attempt: number;
  reason?: string;
}

/** Older sessions have the same switch record without a classified reason. */
export function readModelFallback(value: unknown): ModelFallbackNotice | undefined {
  const data = value as Partial<ModelFallbackNotice> | null;
  if (typeof data?.from !== "string" || typeof data.to !== "string" || typeof data.attempt !== "number") return;
  return { from: data.from, to: data.to, attempt: data.attempt, reason: typeof data.reason === "string" ? data.reason : undefined };
}

type Translate = (key: string, params?: TranslationParams) => string;

export function formatModelFallback(notice: ModelFallbackNotice, t: Translate): string {
  const { from, to, reason, attempt } = notice;
  const description = reason && /^HTTP [45]\d\d$/.test(reason) ? reason
    : reason && /^(auth|rateLimit|quota|network|timeout|unavailable)$/.test(reason) ? t("chat.fallback." + reason)
      : t("chat.fallback.unknown");
  return t("chat.modelFallback", { from, to, reason: description, attempt });
}

/** Provider text may identify a proxy's internal deployment. Never use it for routing. */
export function reportedModelId(error: string): string | undefined {
  return error.match(/(?:^|[\s,;{])["']?model[_-]?id["']?\s*[:=]\s*["']?([\p{L}\p{N}._:/@+-]{1,256})(?=$|[\s;,"'}\]])/iu)?.[1];
}
export interface ModelChangeNotice {
  id: string;
  afterEntryId: string;
  from: ModelIdentity;
  to: ModelIdentity;
}

/** Project persisted model metadata onto the visible branch without adding model-context messages. */
export function collectModelChangeNotices(entries: SessionEntry[], leafId: string | null | undefined, visibleIds: string[]): ModelChangeNotice[] {
  if (leafId === null) return [];
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const path: SessionEntry[] = [];
  const seen = new Set<string>();
  let entry = leafId ? byId.get(leafId) : entries.at(-1);
  while (entry && !seen.has(entry.id)) {
    seen.add(entry.id);
    path.push(entry);
    entry = entry.parentId ? byId.get(entry.parentId) : undefined;
  }
  const visible = new Map(visibleIds.map((id, index) => [id, index]));
  const notices: ModelChangeNotice[] = [];
  let model: ModelIdentity | undefined;
  let afterEntryId: string | undefined;
  let afterIndex = -1;
  let hasReply = false;
  for (const current of path.reverse()) {
    if (current.type === "custom_message" && current.customType === "piora-side-boundary") {
      afterEntryId = undefined;
      afterIndex = -1;
      hasReply = false;
      continue;
    }
    // The SDK places a compaction summary before retained messages, although
    // the summary entry was appended later. Anchor to the last displayed row.
    const index = visible.get(current.id);
    if (index !== undefined && index > afterIndex) {
      afterEntryId = current.id;
      afterIndex = index;
    }
    if (current.type === "message" && current.message.role === "assistant") {
      hasReply = true;
      if (current.message.provider && current.message.model) model = { provider: current.message.provider, modelId: current.message.model };
    }
    if (current.type !== "model_change") continue;
    const next = { provider: current.provider, modelId: current.modelId };
    if (hasReply && afterEntryId && model && (model.provider !== next.provider || model.modelId !== next.modelId)) {
      notices.push({ id: current.id, afterEntryId, from: model, to: next });
    }
    model = next;
  }
  return notices;
}

/** Insert after all fragments of the anchored message, outside collapsed process groups. */
export function insertModelChangeRows(rows: ChatHistoryRow[], entryIds: string[], notices: ModelChangeNotice[], messages?: AgentMessage[]): ChatHistoryRow[] {
  if (!notices.length) return rows;
  const indices = new Map(entryIds.map((id, index) => [id, index]));
  const added = notices.flatMap(notice => {
    const index = indices.get(notice.afterEntryId);
    // Both the indexed and direct readers return the SDK model_change just
    // before the visible continuation. Keep only the richer automatic notice.
    const next = index === undefined ? undefined : messages?.[index + 1];
    if (next?.role === "custom" && next.customType === "piora-model-fallback") {
      const fallback = readModelFallback(next.details);
      if (fallback?.from === notice.from.provider + "/" + notice.from.modelId
        && fallback.to === notice.to.provider + "/" + notice.to.modelId) return [];
    }
    return index === undefined ? [] : [{ key: `model-change:${notice.id}`, index: index + .5, modelChange: notice }];
  });
  return [...rows, ...added].sort((a, b) => a.index - b.index);
}
