import { normalizeAssistantContent } from "./read-runtime/assistant-content.mjs";
import type { AgentMessage, AssistantContentBlock } from "./types";

export function normalizeToolCalls(message: AgentMessage): AgentMessage {
  // The display projection accepts both Pi blocks and provider-shaped
  // entries restored from older sessions.
  if (message.role !== "assistant") return message;
  return { ...message, content: normalizeAssistantContent(message) as AssistantContentBlock[] };
}
