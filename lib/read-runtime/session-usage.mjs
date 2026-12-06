export const ESTIMATED_IMAGE_CHARS = 4_800;

export function contextTokensFromUsage(message) {
  if (message?.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") return null;
  const usage = message.usage;
  if (!usage) return null;
  const tokens = Number.isFinite(usage.totalTokens) && usage.totalTokens > 0 ? usage.totalTokens
    : ["input", "output", "cacheRead", "cacheWrite"].reduce((sum, key) => sum + (Number.isFinite(usage[key]) ? usage[key] : 0), 0);
  return tokens > 0 ? tokens : null;
}
