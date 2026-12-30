"use client";
import { useEffect, useRef, useState } from "react";
import { REPLY_PROTOCOL_VERSION, type ReplyModel, type ReplyResult, type ReplySettings, type ReplySource } from "@/lib/reply-suggestions";
import { readReplySettings, subscribeReplySettings } from "@/lib/reply-suggestions-settings";
import { cacheReply, readComposerRecord, replyCacheKey } from "@/lib/reply-storage";

function waitForSettlement(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export function useReplySuggestions(source: ReplySource | null, locale: string, sessionModel?: ReplyModel | null) {
  const [settings, setSettings] = useState<ReplySettings>();
  const [retryState, retry] = useState({ key: "", count: 0 });
  const [state, setState] = useState<{ key: string; result?: ReplyResult; error?: string; retried?: boolean }>({ key: "" });
  const completed = useRef({ key: "", count: 0 });
  useEffect(() => { const refresh = () => setSettings(readReplySettings()); refresh(); return subscribeReplySettings(refresh); }, []);
  const key = source?.text && settings?.enabled ? JSON.stringify([
    source, settings.model, settings.systemPrompt, locale, REPLY_PROTOCOL_VERSION,
    ...(settings.model ? [] : [sessionModel ?? null]),
  ]) : "";
  const attempt = retryState.key === key ? retryState.count : 0;
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    let alive = true;
    void (async () => {
      const retried = attempt > 0 && (completed.current.key !== key || completed.current.count !== attempt);
      setState({ key, retried });
      let cacheKey: string | undefined;
      try {
        const identity = JSON.parse(key);
        if (identity[1] || identity[5]) {
          cacheKey = await replyCacheKey(identity);
          const cached = !retried && await readComposerRecord<{ result: ReplyResult }>("replies", cacheKey);
          if (!alive) return;
          if (cached) { setState({ key, result: cached.result }); void cacheReply(cacheKey, cached.result).catch(() => {}); return; }
        }
      } catch { /* Cache is optional; extraction and sending remain available. */ }
      if (!alive) return;
      const [snapshot, model, systemPrompt, language] = JSON.parse(key) as [ReplySource, unknown, string, string];
      try {
        const delays = [300, 900, 1_800];
        for (let pendingAttempt = 0; ; pendingAttempt++) {
          const res = await fetch(`/api/sessions/${encodeURIComponent(snapshot.sessionId)}/reply-suggestions`, {
            method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
            body: JSON.stringify({ sourceEntryId: snapshot.sourceEntryId, leafId: snapshot.leafId, model, systemPrompt, locale: language }),
          });
          const data = await res.json();
          if (!alive) return;
          if (res.status === 409 && data.code === "stale_source" && pendingAttempt < delays.length) {
            await waitForSettlement(delays[pendingAttempt], controller.signal);
            if (!alive) return;
            continue;
          }
          if (!res.ok) { setState({ key, error: data.code ?? "provider_error" }); return; }
          if (!Array.isArray(data.groups)) { setState({ key, error: "invalid_output" }); return; }
          // Resetting the effect dependency here used to start another request
          // immediately after a successful retry when storage was unavailable.
          completed.current = { key, count: attempt };
          setState({ key, result: data, retried });
          if (cacheKey) await cacheReply(cacheKey, data).catch(() => {});
          return;
        }
      } catch { if (alive && !controller.signal.aborted) setState({ key, error: "network_error" }); }
    })();
    return () => { alive = false; controller.abort(); };
  }, [key, attempt]);
  const current = state.key === key ? state : undefined;
  const loading = !!key && !current?.result && !current?.error;
  return {
    sourceKey: key, loading, retried: current?.retried, result: current?.result, error: current?.error,
    retry: () => {
      if (!key || loading) return;
      setState({ key, retried: true });
      retry({ key, count: attempt + 1 });
    },
  };
}
