import type { AgentMessage, SessionEntry } from "../types";

export { isHistoryImageMime, rawHistoryImage } from "../read-runtime/history-payload.mjs";

export function historyDeferredContent(entry: SessionEntry): Pick<AgentMessage, "deferredContent" | "deferredByteLength" | "deferredEntryId"> {
  const metadata = entry as SessionEntry & { deferredContent?: boolean; deferredByteLength?: number; deferredEntryId?: string };
  if (!metadata.deferredContent) return {};
  return { deferredContent: true, deferredByteLength: metadata.deferredByteLength, deferredEntryId: metadata.deferredEntryId };
}
