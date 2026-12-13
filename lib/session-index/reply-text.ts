import { discardDeferredPayload, loadDeferredPayload } from "../session-payload-client";
import type { AssistantMessage } from "../types";

export type ReplyText = { texts: { index: number; text: string }[]; hasTools: boolean };

export function needsReplyText(message: AssistantMessage) {
  return message.deferredContent && message.deferredAssistantBlocks &&
    message.content.some(part => part.type === "text" && part.deferredTextIndex !== undefined);
}

/** Indices refer to the normalized assistant entry before row splitting.
 * Keep the indices on restored text for stable HTML artifact identities.
 * Never join earlier tool segments or thinking to an answer. */
export function withReplyText(preview: AssistantMessage, result: ReplyText): AssistantMessage | undefined {
  if (!preview.deferredAssistantBlocks || result.hasTools !== false || !Array.isArray(result.texts)) return;
  const texts = new Map<number, string>();
  for (const part of result.texts) {
    if (typeof part?.text !== "string" || !Number.isInteger(part.index) || texts.has(part.index)) return;
    texts.set(part.index, part.text);
  }
  const content = [];
  for (const part of preview.content) {
    if (part.type === "toolCall") return;
    if (part.type !== "text" || part.deferredTextIndex === undefined) {
      content.push(part);
      continue;
    }
    const text = texts.get(part.deferredTextIndex);
    // An old projection must not silently pick up a different message.
    if (!text || text.length <= part.text.length || !text.startsWith(part.text)) return;
    content.push({ ...part, text });
  }
  return { ...preview, content, deferredContent: false };
}

export function replyText(message: AssistantMessage) {
  return message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
}

export async function readReplyText(sessionId: string | undefined, message: AssistantMessage) {
  if (!message.deferredContent) return replyText(message);
  if (message.deferredAssistantBlocks && !needsReplyText(message)) return replyText(message);
  if (!sessionId || !message.deferredEntryId) throw new Error("Reply unavailable");
  const result = await loadDeferredPayload(sessionId, message.deferredEntryId, "assistantText");
  function changed(): never {
    discardDeferredPayload(result);
    throw new Error("Reply changed");
  }
  if (!message.deferredAssistantBlocks) {
    // The server collapsed the whole block list to fit the entry limit.
    // An explicit handoff may use the original answer, never a tool trace.
    if (result.hasTools !== false || !Array.isArray(result.texts) || !result.texts.length ||
      result.texts.some(part => typeof part?.text !== "string")) return changed();
    const value = result.texts.map(part => part.text).join("\n");
    if (!value.includes(replyText(message))) return changed();
    return value;
  }
  const restored = withReplyText(message, result);
  if (!restored) return changed();
  return replyText(restored);
}
