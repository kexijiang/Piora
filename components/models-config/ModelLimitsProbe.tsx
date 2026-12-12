"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { compactLimitMeta, modelLimitProblem, positiveTokenCount, type ModelLimitField } from "@/lib/model-limits";
import styles from "../settings/SettingsPrimitives.module.css";
import type { ModelEntry, ProviderEntry } from "./types";

const FIELDS = [
  ["contextWindow", "models.form.contextWindow"],
  ["maxTokens", "models.form.maxTokens"],
] as const;
type ProbeLimits = Partial<Record<ModelLimitField, number>>;
type ProbeProblem = "unsupported" | "authentication" | "timeout" | "network" | "unknown";
type ProbeResponse = { limits?: ProbeLimits; problem?: ProbeProblem; ok?: boolean };

export function ModelLimitsProbe({ providerName, provider, model, onApply }: {
  providerName: string;
  provider: ProviderEntry;
  model: ModelEntry;
  onApply: (limits: ProbeLimits & Pick<ModelEntry, "limitsMeta">) => void;
}) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProbeResponse | null>(null);
  const active = useRef<AbortController | null>(null);
  const baseUrl = model.baseUrl || provider.baseUrl;
  const api = model.api || provider.api;

  useEffect(() => {
    setResult(null);
    setConfirming(false);
    setBusy(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [providerName, provider.apiKey, provider.headers, model.id, api, baseUrl]);

  const limits = result?.limits ?? {};
  const changes = FIELDS.flatMap(([field, label]) => {
    const next = positiveTokenCount(limits[field]);
    return next !== undefined ? [{ field, label, current: model[field], next }] : [];
  });
  const conflict = changes.length > 0 && modelLimitProblem({ ...model, ...limits })?.code === "output-exceeds-context";

  async function probe() {
    if (active.current || !baseUrl?.trim() || !model.id.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    setConfirming(false);
    setBusy(true);
    setResult(null);
    try {
      const response = await fetch("/api/models-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerName, provider: { ...provider, baseUrl, api }, model, limitProbe: true }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]),
      });
      const next = await response.json() as ProbeResponse;
      if (active.current !== controller) return;
      setResult(response.ok && next.ok !== false ? next : { problem: response.status === 401 || response.status === 403 ? "authentication" : "unknown" });
    } catch (error) {
      if (active.current !== controller || controller.signal.aborted) return;
      setResult({ problem: error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "network" });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return <div data-limit-probe style={{ marginTop: 8 }}>
    {busy ? (
      <button type="button" className={styles.button} onClick={() => {
        active.current?.abort();
        active.current = null;
        setBusy(false);
      }}>{t("models.limits.cancelProbe")}</button>
    ) : confirming ? (
      <>
        <p>{t("models.limits.probeCost")}</p>
        <button type="button" className={styles.buttonPrimary} onClick={() => void probe()}>{t("models.limits.startProbe")}</button>
        {" "}
        <button type="button" className={styles.button} onClick={() => setConfirming(false)}>{t("i18n.cancel")}</button>
      </>
    ) : (
      <button type="button" className={styles.button} disabled={!baseUrl?.trim() || !model.id.trim()}
        onClick={() => { setResult(null); setConfirming(true); }}>{t("models.limits.probe")}</button>
    )}
    {changes.length > 0 && (
      <div role="status">
        <p>{t("models.limits.probeGateway")}</p>
        <ul>
          {changes.map(({ field, label, current, next }) => (
            <li key={field}>{t(label)} {current ?? "—"} → {next}</li>
          ))}
        </ul>
        {conflict ? <p>{t("models.limits.probeConflict")}</p> : null}
        <button type="button" className={styles.buttonPrimary} disabled={Boolean(conflict)} onClick={() => {
          const patch: ProbeLimits = {};
          const meta = { ...model.limitsMeta, unavailable: { ...model.limitsMeta?.unavailable } };
          for (const { field, next } of changes) {
            patch[field] = next;
            meta[field] = "probe";
            delete meta.unavailable[field];
          }
          onApply({ ...patch, limitsMeta: compactLimitMeta(meta) });
          setResult(null);
        }}>{t("models.limits.applyProbe")}</button>
      </div>
    )}
    {result?.problem && <p role="status">{t("models.limits.probeProblem." + result.problem)}</p>}
  </div>;
}
