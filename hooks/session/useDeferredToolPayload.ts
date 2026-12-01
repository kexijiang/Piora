"use client";

import { useCallback, useEffect, useState } from "react";
import { loadDeferredPayload } from "@/lib/session-payload-client";
import type { ToolCallContent, ToolResultMessage } from "@/lib/types";

export function useDeferredToolPayload(sessionId: string | undefined, block: ToolCallContent, result: ToolResultMessage | undefined, needed: boolean) {
  const inputEntry = block.deferredInput ? block.deferredEntryId : undefined;
  const resultEntry = result?.deferredPayload || result?.deferredContent ? result.deferredEntryId : undefined;
  const id = block.toolCallId;
  const key = sessionId && (inputEntry || resultEntry) ? JSON.stringify([sessionId, id, inputEntry, resultEntry]) : null;
  const [state, setState] = useState<{ key: string; block?: ToolCallContent; result?: ToolResultMessage; error?: string } | null>(null);
  const ready = Boolean(state && state.key === key);
  const load = useCallback(async () => {
    if (!sessionId) return {};
    const [input, outcome] = await Promise.all([
      inputEntry ? loadDeferredPayload(sessionId, inputEntry, "toolCall", id) : undefined,
      resultEntry ? loadDeferredPayload(sessionId, resultEntry, "toolResult", id) : undefined,
    ]);
    return { block: input?.block, result: outcome?.result };
  }, [id, inputEntry, resultEntry, sessionId]);
  useEffect(() => {
    if (!key || !needed) return;
    let disposed = false;
    void load().then(payload => { if (!disposed) setState({ key, ...payload }); })
      .catch(error => { if (!disposed) setState({ key, error: error instanceof Error ? error.message : String(error) }); });
    return () => { disposed = true; };
  }, [key, load, needed]);
  return {
    block: ready ? state?.block ?? block : block,
    result: ready ? state?.result ?? result : result,
    loading: Boolean(needed && key && !ready),
    error: ready ? state?.error : undefined,
    deferred: Boolean(key),
    load,
  };
}
