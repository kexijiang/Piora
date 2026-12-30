"use client";

import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { compactLimitMeta, modelLimitProblem, positiveTokenCount, type ModelLimitField } from "@/lib/model-limits";
import styles from "../settings/SettingsPrimitives.module.css";
import type { ModelEntry, ProviderEntry } from "./types";
import type { Feature, ProbeFeatures } from "@/lib/models/model-feature-probe";

import { testVision, visionOptions, VisionResult } from "./ComputerVisionProbe";
import type { ComputerVisionResult } from "@/lib/computer/vision-probe";

const FIELDS = [
  ["contextWindow", "models.form.contextWindow"],
  ["maxTokens", "models.form.maxTokens"],
] as const;
type ProbeLimits = Partial<Record<ModelLimitField, number>>;
type ProbeProblem = "unsupported" | "authentication" | "timeout" | "network" | "unknown";
type ProbeResponse = { limits?: ProbeLimits; problem?: ProbeProblem; ok?: boolean; features?: ProbeFeatures };
type Selection = ModelLimitField | Feature;
type ProbePatch = Pick<ModelEntry, "contextWindow" | "maxTokens" | "limitsMeta" | "input" | "toolCalling" | "reasoning">;
const FEATURES = ["image", "tools", "reasoning"] as const;

export function ModelLimitsProbe({ providerName, provider, model, onApply }: {
  providerName: string;
  provider: ProviderEntry;
  model: ModelEntry;
  onApply: (changes: ProbePatch) => void;
}) {
  const { t } = useI18n();
  const [onlyLimits, setOnlyLimits] = useState(false);
  const [vision, setVision] = useState<ComputerVisionResult | "running" | "skipImage" | "skipTools" | "skipUnknown" | null>(null);
  const options = visionOptions({ model, modelId: model.id, provider });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ProbeResponse | null>(null);
  const [selected, setSelected] = useState<Set<Selection>>(new Set());
  const active = useRef<AbortController | null>(null);
  const baseUrl = model.baseUrl || provider.baseUrl;
  const api = model.api || provider.api;

  useEffect(() => {
    setResult(null);
    setVision(null);
    setBusy(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [providerName, provider.apiKey, options, model.id, api, baseUrl]);

  const limits = result?.limits ?? {};
  const patch: ProbePatch = {};
  const meta = { ...model.limitsMeta, unavailable: { ...model.limitsMeta?.unavailable } };
  for (const [field] of FIELDS) {
    const next = positiveTokenCount(limits[field]);
    if (next === undefined || !selected.has(field)) continue;
    patch[field] = next;
    meta[field] = "probe";
    delete meta.unavailable[field];
  }
  const hasLimits = Object.keys(patch).length > 0;
  if (hasLimits) patch.limitsMeta = compactLimitMeta(meta);
  const conflict = hasLimits && modelLimitProblem({ ...model, ...patch })?.code === "output-exceeds-context";
  for (const key of FEATURES) {
    const value = result?.features?.[key];
    if (!selected.has(key) || (value !== "accepted" && value !== "rejected")) continue;
    if (key === "image") patch.input = value === "accepted" ? ["text", "image"] : ["text"];
    else if (key === "tools") patch.toolCalling = value === "accepted";
    else patch.reasoning = value === "accepted";
  }

  function choice(key: Selection, label: string, value: string, known: boolean) {
    return <li key={key} style={{ listStyle: "none", marginBlock: 6 }}>
      <label><input type="checkbox" data-probe-field={key} disabled={!known} checked={known && selected.has(key)}
        onChange={e => {
          const next = new Set(selected);
          if (e.target.checked) next.add(key);
          else next.delete(key);
          setSelected(next);
        }} /> {label} {value}</label>
    </li>;
  }

  async function probe(capabilityProbe: boolean) {
    if (active.current || !baseUrl?.trim() || !model.id.trim()) return;
    const controller = new AbortController();
    active.current = controller;
    setVision(null);
    setBusy(true);
    setResult(null);
    setSelected(new Set());
    if (capabilityProbe) setVision("skipUnknown");
    try {
      const response = await fetch("/api/models-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerName, provider: { ...provider, baseUrl, api }, model, limitProbe: true, capabilityProbe }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(capabilityProbe ? 45_000 : 25_000)]),
      });
      const next = await response.json() as ProbeResponse;
      if (active.current !== controller) return;
      setSelected(new Set(FIELDS.map(([field]) => field).filter(field => positiveTokenCount(next.limits?.[field]) !== undefined)));
      if (!response.ok || next.ok === false) {
        setResult({ problem: response.status === 401 || response.status === 403 ? "authentication" : "unknown" });
        return;
      }
      setResult(next);
      if (!capabilityProbe || next.problem === "authentication") return;
      const { image, tools } = next.features ?? {};
      if (image !== "accepted" || tools !== "accepted") {
        setVision(image === "rejected" ? "skipImage" : tools === "rejected" ? "skipTools" : "skipUnknown");
        return;
      }
      setVision("running");
      const check = await testVision({ providerName, modelId: model.id, provider, model }, controller.signal);
      if (active.current === controller) setVision(check);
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
    {model.toolCalling !== undefined && <p data-tool-acceptance>
      {t("models.limits.tools")} · {t(model.toolCalling ? "models.limits.accepted" : "models.limits.rejected")}
    </p>}
    <p style={{ fontSize: "var(--text-xs)", color: "var(--text-muted)" }}>{t("models.limits.probeCost")}</p>
    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <button type="button" className={styles.buttonPrimary} disabled={!baseUrl?.trim() || !model.id.trim()}
        onClick={() => {
          if (!busy) return void probe(!onlyLimits);
          active.current?.abort();
          active.current = null;
          setBusy(false);
          setVision(null);
        }}>{t(busy ? "models.limits.cancelProbe" : "models.limits.probe")}</button>
      <label><input type="checkbox" checked={onlyLimits} disabled={busy} onChange={e => setOnlyLimits(e.target.checked)} /> {t("models.limits.limitsOnly")}</label>
    </div>
    {(result?.features || FIELDS.some(([field]) => positiveTokenCount(limits[field]) !== undefined)) && (
      <div role="status">
        <strong>{t("models.limits.sectionLimits")}</strong>
        <p>{t("models.limits.probeGateway")}</p>
        <ul style={{ padding: 0 }}>
          {FIELDS.map(([field, label]) => {
            const value = positiveTokenCount(limits[field]);
            return choice(field, t(label), value === undefined ? t("models.limits.unknown") : `${model[field] ?? "—"} → ${value}`, value !== undefined);
          })}
        </ul>
        {result?.features && <strong>{t("models.limits.sectionFeatures")}</strong>}
        <ul style={{ padding: 0 }}>
          {result?.features && FEATURES.map(key => {
            const value = result.features?.[key] ?? "unknown";
            return choice(key, t(`models.limits.${key}`), t(`models.limits.${value}`), value === "accepted" || value === "rejected");
          })}
        </ul>
        {result?.features && <p>{t("models.limits.probeEvidence")}</p>}
        {conflict ? <p>{t("models.limits.probeConflict")}</p> : null}
        <button type="button" className={styles.buttonPrimary} disabled={busy || conflict || !Object.keys(patch).length} onClick={() => {
          onApply(patch);
          setVision(null);
          setResult(null);
        }}>{t("models.limits.applyProbe")}</button>
      </div>
    )}
    {result && vision && <div data-computer-vision-probe>
      <strong>{t("models.limits.sectionVision")}</strong>
      {typeof vision === "string" ? <p role="status">{t("models.limits." + vision)}</p> :
        <VisionResult result={vision} draft imageEnabled={model.input?.includes("image") === true} />}
    </div>}
    {result?.problem && <p role="status">{t("models.limits.probeProblem." + result.problem)}</p>}
  </div>;
}
