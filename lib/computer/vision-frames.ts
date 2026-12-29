/** Scope is deliberately narrow. Browser results, attachments and other tools
 * retain their existing image policy. Include legacy, untagged desktop shots. */
export function isComputerFrame(value: unknown): boolean {
  const message = value as { role?: string; toolName?: string; content?: unknown } | null;
  return message?.role === "toolResult" && message.toolName === "computer_control"
    && Array.isArray(message.content) && message.content.some(block => block?.type === "image");
}

export function isModelBoundComputerResult(value: unknown): boolean {
  const message = value as { role?: string; toolName?: string; details?: { modelBound?: boolean } } | null;
  return message?.role === "toolResult" && message.toolName === "computer_control"
    && (message.details?.modelBound !== false || isComputerFrame(value));
}

/** Legacy Windows-MCP screenshots still use physical pixels. Only window
 * frames with a frameId can skip the generic coordinate conversion note. */
export function isNormalizedComputerFrame(value: unknown): boolean {
  return isComputerFrame(value) && typeof (value as { details?: { frameId?: unknown } }).details?.frameId === "string";
}

const PREVIOUS_FRAME = "[Earlier desktop image omitted. Use only the latest frame for input.]";

/** Each observation represents one window. The most recent pair is enough to
 * compare an action with its outcome. Keep tool IDs, action text and history. */
export function retainRecentComputerFrames<T>(messages: readonly T[]): T[] {
  const result = [...messages];
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (!isComputerFrame(messages[i]) || ++count <= 2) continue;
    const frame = messages[i] as { content: { type: string }[] };
    result[i] = { ...messages[i], content: frame.content.map(block =>
      block.type === "image" ? { type: "text", text: PREVIOUS_FRAME } : block) };
  }
  return result;
}
