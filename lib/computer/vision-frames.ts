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

const knownOperations = new Set(["observe", "verify", "wait", "zoom", "click", "drag", "scroll", "invoke", "type", "key"]);

/** Keep the latest before/after pair. In long runs replace completed batches
 * of old observations with short, structured evidence. Only use host metadata
 * and keep every tool response paired with its call. Never summarize errors,
 * user text, app labels, validation warnings or other tools. */
export function retainRecentComputerFrames<T>(messages: readonly T[]): T[] {
  const result = [...messages];
  const older: number[] = [];
  let count = 0;
  let currentTurn = true;
  let handedBack = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const frame = messages[i] as { role?: string; toolName?: string; isError?: boolean; content: { type: string }[];
      details?: { operation?: string; verification?: string; recovery?: boolean; documentChanged?: boolean; handback?: boolean } };
    if (frame?.role === "user") currentTurn = false;
    if (!isComputerFrame(frame)) {
      if (frame?.role === "toolResult" && frame.toolName === "computer_control" && frame.details?.operation === "handoff") handedBack = true;
      continue;
    }
    const d = frame.details;
    if (!handedBack && ++count <= 2) {
      if (d?.handback) handedBack = true;
      continue;
    }
    if (currentTurn && isNormalizedComputerFrame(frame) && !frame.isError && !d?.documentChanged &&
        !d?.recovery && knownOperations.has(d?.operation ?? "") && ["fresh", "cached", "changed"].includes(d?.verification ?? "")) older.push(i);
    result[i] = { ...messages[i], content: frame.content.map(block =>
      block.type === "image" ? { type: "text", text: PREVIOUS_FRAME } : block) };
  }
  older.reverse();
  for (let start = 0; start + 4 <= older.length; start += 4) {
    const batch = older.slice(start, start + 4);
    const evidence: string[] = [];
    for (const index of batch) {
      const { operation, verification } = (messages[index] as { details: { operation: string; verification: string } }).details;
      evidence.push(operation + "/" + verification);
      const text = index === batch[3]
        ? "[Desktop checkpoint: " + evidence.join(", ") + ". Screen evidence only. Use the latest frame.]"
        : "[Earlier " + operation + " frame omitted.]";
      result[index] = { ...messages[index], content: [{ type: "text", text }] };
    }
  }
  return result;
}
