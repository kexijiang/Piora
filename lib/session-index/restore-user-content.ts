import { prepareMessageRetry } from "../message-retry";
import { loadDeferredPayload } from "../session-payload-client";
import type { UserMessage } from "../types";
import { restoreDeferredUserImages } from "./deferred-user-image";

export async function restoreProjectedUserMessage(message: UserMessage, sessionId: string, entryId: string, withImages = true) {
  if (message.deferredContent && message.deferredEntryId) {
    const original = (await loadDeferredPayload(sessionId, entryId, "message")).message;
    if (original.role !== "user") throw new Error("Original user message is unavailable");
    message = { ...message, ...original, deferredContent: original.deferredContent, deferredEntryId: undefined };
  }
  return withImages ? restoreDeferredUserImages(message, sessionId, entryId) : message;
}

export async function prepareHistoryMessageRetry(
  message: UserMessage, sessionId: string | undefined, entryId: string | undefined, withoutImages = false,
) {
  if (!message.recoveryDraft && sessionId && entryId) message = await restoreProjectedUserMessage(message, sessionId, entryId, !withoutImages);
  if (withoutImages && Array.isArray(message.content)) message = { ...message, content: message.content.filter(block => block.type !== "image") };
  return prepareMessageRetry(message, async () => {
    if (!sessionId || !entryId) throw new Error("Original user message is unavailable");
    const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}/prompt-material`);
    const data = await response.json() as { content?: string; error?: string };
    if (!response.ok || typeof data.content !== "string") throw new Error(data.error ?? `HTTP ${response.status}`);
    return data.content;
  });
}

export async function readProjectedUserText(sessionId: string, entryId: string, preview: UserMessage) {
  const restored = await restoreProjectedUserMessage(preview, sessionId, entryId, false);
  if (restored.deferredContent) {
    const retry = await prepareHistoryMessageRetry(restored, sessionId, entryId, true);
    return retry.message;
  }
  return typeof restored.content === "string" ? restored.content : restored.content.filter(block => block.type === "text").map(block => block.text).join("\n");
}
