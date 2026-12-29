import type { AgentMessage } from "../types";

export interface ComputerTurnStats {
  attempts: number;
  succeeded: number;
  uncertain: number;
  frames: number;
  tokens?: number;
  elapsedMs?: number;
}

/** The tool completion rate is not the business outcome. Attribute model usage
 * to the whole user turn, including other tools, and only if it was reported. */
export function computerTurnStats(messages: readonly AgentMessage[]) {
  const results = new Map<number, ComputerTurnStats>();
  let last = -1, tokens = 0, usageKnown = true, completeTurn = false;
  let elapsedMs: number | undefined = 0;
  let stats = empty();
  function empty() { return { attempts: 0, succeeded: 0, uncertain: 0, frames: 0 }; }
  function flush() {
    if (!stats.attempts || last < 0 || !completeTurn) return;
    results.set(last, { ...stats, ...(usageKnown && tokens > 0 && { tokens }),
      ...(elapsedMs !== undefined && { elapsedMs }) });
  }
  for (const [index, message] of messages.entries()) {
    if (message.role === "user") {
      flush();
      stats = empty();
      elapsedMs = 0;
      last = -1;
      tokens = 0;
      usageKnown = true;
      completeTurn = true;
    } else if (message.role === "assistant") {
      const u = message.usage;
      const count = u?.totalTokens ?? (u && u.input + u.output + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0));
      if (typeof count !== "number" || !Number.isFinite(count)) usageKnown = false;
      else tokens += count;
      last = message.stopReason && message.stopReason !== "toolUse" ? index : -1;
    } else if (message.role === "toolResult" && !message.isStreaming && message.toolName === "computer_control") {
      const details = message.details as { dispatch?: string; verification?: string; isError?: boolean } | undefined;
      const unknown = details?.dispatch === "unknown" || details?.verification === "unknown";
      const duration = message.durationMs;
      if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) elapsedMs = undefined;
      else if (elapsedMs !== undefined) elapsedMs += duration;
      stats.attempts++;
      if (!message.isError && !details?.isError && !unknown) stats.succeeded++;
      if (unknown || (details?.dispatch === "sent" && ["unchanged", "unstable"].includes(details.verification ?? ""))) stats.uncertain++;
      if (Array.isArray(message.content) && message.content.some(c => c.type === "image")) stats.frames++;
    }
  }
  flush();
  return results;
}
