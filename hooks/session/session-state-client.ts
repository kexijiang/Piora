import { isPermissionMode, type ToolPermissionState } from "@/lib/tool-permission-policy";
import type { ToolReviewRecord } from "@/lib/tool-review-types";
import { MAX_CHAT_TIMING_IDS, type ChatStateBundle } from "@/lib/session-index/state-bundle-types";

export { chatTimingPromptIds } from "@/lib/session-index/state-bundle-types";

export async function fetchChatStateBundle<TState>(
  sid: string, ids: readonly string[] | undefined, signal: AbortSignal, recoveredKeys: readonly string[] = [],
): Promise<ChatStateBundle<TState> | null> {
  const query = new URLSearchParams({ view: "chat", include: "bundle" });
  if (!ids) query.set("timingSource", "tail");
  // Leave room under the HTTP request-target limit for long legacy prompt IDs.
  for (const [name, values] of [["timingPromptId", ids?.slice(-MAX_CHAT_TIMING_IDS) ?? []], ["trackedPromptId", recoveredKeys.slice(0, 100)]] as const) {
    for (const id of values) {
      const field = new URLSearchParams([[name, id]]);
      if (query.toString().length + field.toString().length > 6400) break;
      query.append(name, id);
    }
  }
  const result = await fetch(`/api/sessions/${encodeURIComponent(sid)}/state?${query}`, { signal, cache: "no-store" });
  if (!result.ok) return null;
  const bundle = await result.json() as ChatStateBundle<TState> | null;
  return bundle?.sessionId === sid && typeof bundle.running === "boolean" && isPermissionMode(bundle.toolPermission?.mode)
    && Array.isArray(bundle.toolReviews) && Array.isArray(bundle.commandSnapshot?.items)
    && Array.isArray(bundle.timingPromptIds) && Array.isArray(bundle.taskTimings) ? bundle : null;
}

type FallbackState<TState> = Pick<ChatStateBundle<TState>, "running" | "state" | "workflowSnapshot" | "workflowStateStatus"> & {
  toolPermission?: ToolPermissionState;
  toolReviews?: ToolReviewRecord[];
};

export async function fetchChatStateFallback<TState>(sid: string, signal: AbortSignal): Promise<FallbackState<TState> | null> {
  const scopedSignal = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
  const base = `/api/sessions/${encodeURIComponent(sid)}`;
  const read = async <T,>(path: string): Promise<T | null> => {
    try {
      const result = await fetch(base + path, { signal: scopedSignal, cache: "no-store" });
      return result.ok ? await result.json() as T : null;
    } catch { return null; }
  };
  const [state, permission, reviews] = await Promise.all([
    read<FallbackState<TState>>("/state?view=chat"),
    read<ToolPermissionState>("/permissions"),
    read<{ reviews?: ToolReviewRecord[] }>("/tool-reviews"),
  ]);
  if (signal.aborted || !state && !permission && !reviews) return null;
  return {
    ...state, running: state?.running ?? false,
    ...(permission && isPermissionMode(permission.mode) && { toolPermission: permission }),
    ...(Array.isArray(reviews?.reviews) && { toolReviews: reviews.reviews }),
  };
}
