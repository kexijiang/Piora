import type { AgentMessage, ToolCallContent, ToolResultMessage } from "./types";

type PayloadResponse = {
  toolCall: { block: ToolCallContent };
  toolResult: { result: ToolResultMessage };
  message: { message: AgentMessage };
};

const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_ITEMS = 64;
let cachedBytes = 0;
const cache = new Map<string, { value: PayloadResponse[keyof PayloadResponse]; bytes: number }>();
const inFlight = new Map<string, Promise<PayloadResponse[keyof PayloadResponse]>>();

export function loadDeferredPayload<K extends keyof PayloadResponse>(
  sessionId: string, entryId: string, kind: K, toolCallId?: string,
): Promise<PayloadResponse[K]> {
  const query = new URLSearchParams({ kind });
  if (toolCallId) query.set("toolCallId", toolCallId);
  const url = `/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}/payload?${query}`;
  const stored = cache.get(url);
  if (stored) {
    cache.delete(url);
    cache.set(url, stored);
    return Promise.resolve(stored.value as PayloadResponse[K]);
  }
  const pending = inFlight.get(url);
  if (pending) return pending as Promise<PayloadResponse[K]>;
  const request = fetch(url, { signal: AbortSignal.timeout(30_000) }).then(async response => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const serialized = await response.text();
    const value = JSON.parse(serialized) as PayloadResponse[K];
    const bytes = Number(response.headers.get("content-length")) || serialized.length * 3;
    if (bytes <= MAX_CACHE_BYTES) {
      cache.set(url, { value, bytes });
      cachedBytes += bytes;
      while (cachedBytes > MAX_CACHE_BYTES || cache.size > MAX_CACHE_ITEMS) {
        const first = cache.entries().next().value;
        if (!first) break;
        cache.delete(first[0]);
        cachedBytes -= first[1].bytes;
      }
    }
    return value;
  }).finally(() => inFlight.delete(url));
  inFlight.set(url, request);
  return request;
}
