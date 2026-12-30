"use client";

import { useEffect, useState } from "react";
import {
  defaultPredictionSettings, normalizePredictionText, readPredictionSettings, reportPredictionUnavailable, subscribePredictionSettings,
  type PredictionSettings,
} from "@/lib/input-prediction";
import type { ReplyModel, ReplySource } from "@/lib/reply-suggestions";
import { cacheComposerReply, readComposerRecord, replyCacheKey } from "@/lib/reply-storage";

export function usePredictionSettings(cwd?: string | null) {
  const [scope, setScope] = useState<{ cwd: typeof cwd; settings: PredictionSettings }>();
  useEffect(() => {
    const refresh = () => setScope({ cwd, settings: readPredictionSettings(cwd) });
    refresh();
    return subscribePredictionSettings(refresh);
  }, [cwd]);
  return scope?.cwd === cwd ? scope?.settings ?? defaultPredictionSettings() : defaultPredictionSettings();
}

// Prediction is an optional placeholder. Only the settings panel needs availability hints.
export function useInputPrediction(source: ReplySource | null, cwd: string | null | undefined, locale: string, model?: ReplyModel | null) {
  const settings = usePredictionSettings(cwd);
  const [result, setResult] = useState<{ key: string; text: string }>();
  const key = source && settings.enabled
    ? JSON.stringify([source.sessionId, source.sourceEntryId, source.leafId, settings, locale, settings.model ?? model ?? null])
    : "";

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const [sessionId, sourceEntryId, leafId, config, language, effectiveModel] = JSON.parse(key) as [
      string, string, string | null, PredictionSettings, string, ReplyModel | null,
    ];
    const headers = { "Content-Type": "application/json" };
    const body = JSON.stringify({ ...config, sourceEntryId, leafId, locale: language });
    const requestPrediction = async () => {
      let cacheKey: string | undefined;
      try {
        if (effectiveModel) {
          const version = config.model ? "v3" : "follow:v1";
          cacheKey = `prediction:${version}:${await replyCacheKey([sessionId, sourceEntryId, leafId, effectiveModel, config.maxCharacters, config.prompt, language])}`;
          const saved = await readComposerRecord<{ text: string }>("replies", cacheKey);
          if (controller.signal.aborted) return;
          if (saved && typeof saved.text === "string") {
            reportPredictionUnavailable(cwd, null);
            setResult({ key, text: normalizePredictionText(saved.text, config.maxCharacters) });
            return;
          }
        }
      } catch { /* Prediction can still run when local storage is unavailable. */ }
      if (controller.signal.aborted) return;
      const url = `/api/sessions/${encodeURIComponent(sessionId)}/input-prediction`;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(config.timeoutMs + 2_000)]);
      const run = () => fetch(url, { method: "POST", headers, body, signal });
      const skip = (reason?: string, status?: number) => {
        if (controller.signal.aborted) return;
        if (reason === "model_unavailable") reportPredictionUnavailable(cwd, "model_unavailable");
        else if (reason === "timeout" || status === 408 || status === 504) reportPredictionUnavailable(cwd, "timeout");
        setResult(undefined);
      };
      try {
        let response = await run();
        if (response.status === 409 && !signal.aborted) {
          // The visible reply can arrive just before its session file settles.
          await new Promise<void>(resolve => setTimeout(resolve, 500));
          signal.throwIfAborted();
          response = await run();
        }
        const data = await response.json().catch(() => null);
        signal.throwIfAborted();
        if (!response.ok || typeof data?.text !== "string") return skip(data?.reason, response.status);
        reportPredictionUnavailable(cwd, null);
        const text = normalizePredictionText(data.text, config.maxCharacters);
        setResult({ key, text });
        if (cacheKey) void cacheComposerReply(cacheKey, { text }).catch(() => {});
      } catch {
        skip(signal.reason?.name === "TimeoutError" ? "timeout" : undefined);
      }
    };
    const timer = setTimeout(() => void requestPrediction(), 700);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, cwd]);

  return result?.key === key ? result.text : "";
}
