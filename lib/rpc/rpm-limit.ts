// A generic 429 can indicate a billing or daily quota error. Only minute-based
// throttling gets the longer wait. The SDK still owns admission and retry count.
export const RPM_WINDOW_MS = 60_000;

export function isRpmLimit(message: unknown): message is string {
  return typeof message === "string" && (
    /\bTM\.00000007\b|["']type["']\s*:\s*["']RPM["']/i.test(message)
    || (/\brpm\b|requests? per min(?:ute)?\b|times\s*:\s*1\s*minute\b/i.test(message)
      && /rate.?limit|throttl|too many requests|\b429\b/i.test(message))
  );
}

export interface RetryInfo {
  attempt: number;
  maxAttempts: number;
  errorMessage?: string;
  retryAt?: number;
}

export function retryInfoFromEvent(event: Record<string, unknown>, now = Date.now()): RetryInfo {
  const errorMessage = typeof event.errorMessage === "string" ? event.errorMessage : undefined;
  return {
    attempt: Number(event.attempt), maxAttempts: Number(event.maxAttempts), errorMessage,
    ...(isRpmLimit(errorMessage) ? { retryAt: now + Math.max(RPM_WINDOW_MS, Number(event.delayMs) || 0) } : {}),
  };
}

/** One deadline per channel in this runtime. SDK backoff counts toward the wait. */
export interface RpmCooldown {
  remaining(): number;
  record(): void;
}

export function createRpmCooldown() {
  const deadlines = new Map<string, number>();
  return (model: unknown): RpmCooldown => {
    const provider = String((model as { provider?: string } | undefined)?.provider ?? "");
    return {
      remaining: () => Math.max(0, (deadlines.get(provider) ?? 0) - Date.now()),
      record: () => deadlines.set(provider, Date.now() + RPM_WINDOW_MS),
    };
  };
}
