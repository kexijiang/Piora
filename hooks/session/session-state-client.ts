import { isPendingDialog, type PendingDialog } from "@/lib/session-index/dialog-replay";
import { isPermissionMode, type ToolPermissionState } from "@/lib/tool-permission-policy";
import type { ToolReviewRecord } from "@/lib/tool-review-types";
import { selectChatTimingTail } from "@/lib/session-index/history-query";
import { MAX_CHAT_TIMING_IDS, type ChatStateBundle } from "@/lib/session-index/state-bundle-types";

export { chatTimingPromptIds } from "@/lib/session-index/state-bundle-types";

function appendPromptIds(query: URLSearchParams, name: string, values: readonly string[]) {
  // Stay below the HTTP request-target limit, including encoded legacy IDs.
  for (const id of values) {
    if (!id || id.length > 512) continue;
    const field = new URLSearchParams([[name, id]]);
    if (query.toString().length + field.toString().length > 6400) break;
    query.append(name, id);
  }
}

export type ChatCommandSnapshot = Pick<ChatStateBundle, "sessionId" | "commandSnapshot" | "taskTimings" | "timingPromptIds">
  & { running?: boolean };

export async function fetchChatCommandSnapshot(
  sid: string, ids: readonly string[], recoveredKeys: readonly string[], signal: AbortSignal,
): Promise<ChatCommandSnapshot | null> {
  const query = new URLSearchParams({ view: "operations", scope: "chat", offset: "0" });
  appendPromptIds(query, "timingPromptId", ids.slice(-MAX_CHAT_TIMING_IDS));
  appendPromptIds(query, "trackedPromptId", recoveredKeys.slice(0, 100));
  const response = await fetch(`/api/sessions/${encodeURIComponent(sid)}/submissions?${query}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]), cache: "no-store",
  });
  if (!response.ok) return null;
  const { items, nextOffset, taskTiming, taskTimings } = await response.json() as ChatCommandSnapshot["commandSnapshot"]
    & Pick<ChatCommandSnapshot, "taskTimings">;
  if (!Array.isArray(items) || !Array.isArray(taskTimings)) return null;
  return {
    sessionId: sid, commandSnapshot: { items, nextOffset, taskTiming }, taskTimings,
    timingPromptIds: query.getAll("timingPromptId"),
  };
}

export async function fetchChatStateBundle<TState>(
  sid: string, ids: readonly string[] | undefined, signal: AbortSignal, recoveredKeys: readonly string[] = [],
  onDialogs?: (dialogs: readonly PendingDialog[]) => void,
): Promise<ChatStateBundle<TState> | null> {
  const query = new URLSearchParams({ view: "chat", include: "bundle" });
  if (!ids) selectChatTimingTail(query);
  appendPromptIds(query, "timingPromptId", ids?.slice(-MAX_CHAT_TIMING_IDS) ?? []);
  appendPromptIds(query, "trackedPromptId", recoveredKeys.slice(0, 100));
  if (onDialogs) query.set("dialogs", "initial");
  const result = await fetch(`/api/sessions/${encodeURIComponent(sid)}/state?${query}`, { signal, cache: "no-store" });
  if (!result.ok) return null;
  const body = await result.json() as (ChatStateBundle<TState> & { initialDialogs?: PendingDialog[] }) | null;
  if (signal.aborted || body?.sessionId !== sid || typeof body.running !== "boolean" || !isPermissionMode(body.toolPermission?.mode)
    || !Array.isArray(body.toolReviews) || !Array.isArray(body.commandSnapshot?.items)
    || !Array.isArray(body.timingPromptIds) || !Array.isArray(body.taskTimings)) return null;
  const { initialDialogs, ...bundle } = body;
  if (onDialogs && body.running && Array.isArray(initialDialogs) && initialDialogs.length
    && initialDialogs.every(item => item?.type === "extension_ui_request" && isPendingDialog(item))) {
    onDialogs(initialDialogs);
  }
  return bundle;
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
