"use client";

import { useEffect, useRef, useState } from "react";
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

type PredictionFailure = "failed" | "network" | "unavailable" | "timedOut" | "stale" | "tooLarge" | "rejected" | "provider" | "busy";
type PredictionResult = { key: string; attempt: number; text: string; failure?: PredictionFailure };

function predictionFailure(status: number, reason?: string): PredictionFailure {
  if (status === 409) return "stale";
  if (reason === "request_rejected") return "rejected";
  if (reason === "context_too_large" || status === 413) return "tooLarge";
  if (reason === "timeout" || status === 408 || status === 504) return "timedOut";
  if (reason === "model_unavailable") return "unavailable";
  if (reason === "network_error") return "network";
  if (reason === "provider_error") return "provider";
  if (reason === "busy" || status === 429) return "busy";
  if (status >= 400 && status < 500 && status !== 422) return "rejected";
  return "failed";
}

export function useInputPrediction(source: ReplySource | null, cwd: string | null | undefined, locale: string, model?: ReplyModel | null) {
  const settings = usePredictionSettings(cwd);
  const [result, setResult] = useState<PredictionResult>();
  const [attempt, setAttempt] = useState(0);
  const retryKey = useRef("");
  const key = source && settings.enabled
    ? JSON.stringify([source.sessionId, source.sourceEntryId, source.leafId, settings, locale, settings.model ?? model ?? null])
    : "";

  useEffect(() => {
    if (!key) return;
    const manual = retryKey.current === key;
    retryKey.current = "";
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
          const saved = manual ? null : await readComposerRecord<{ text: string }>("replies", cacheKey);
          if (controller.signal.aborted) return;
          if (saved && typeof saved.text === "string") {
            reportPredictionUnavailable(cwd, null);
            setResult({ key, attempt, text: normalizePredictionText(saved.text, config.maxCharacters) });
            return;
          }
        }
      } catch { /* Prediction can still run when local storage is unavailable. */ }
      if (controller.signal.aborted) return;
      const url = `/api/sessions/${encodeURIComponent(sessionId)}/input-prediction`;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(config.timeoutMs + 2_000)]);
      const run = () => fetch(url, { method: "POST", headers, body, signal });
      const fail = (failure: PredictionFailure) => {
        if (controller.signal.aborted) return;
        if (failure === "unavailable") reportPredictionUnavailable(cwd, "model_unavailable");
        if (failure === "timedOut") reportPredictionUnavailable(cwd, "timeout");
        setResult({ key, attempt, text: "", failure });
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
        if (!response.ok) return fail(predictionFailure(response.status, data?.reason));
        if (typeof data?.text !== "string") return fail("failed");
        reportPredictionUnavailable(cwd, null);
        const text = normalizePredictionText(data.text, config.maxCharacters);
        setResult({ key, attempt, text });
        if (cacheKey) void cacheComposerReply(cacheKey, { text }).catch(() => {});
      } catch (error) {
        fail(signal.reason?.name === "TimeoutError" ? "timedOut" : error instanceof TypeError ? "network" : "failed");
      }
    };
    const timer = setTimeout(() => void requestPrediction(), manual ? 0 : 700);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, cwd, attempt]);

  const current = key && result?.key === key && result.attempt === attempt ? result : undefined;
  const status = current?.failure ?? null;
  const canRetry = status && status !== "tooLarge" && status !== "rejected" && status !== "unavailable";
  const retry = canRetry ? () => {
    retryKey.current = key;
    setAttempt(value => value + 1);
  } : undefined;
  return { text: current?.text ?? "", status, retry };
}
