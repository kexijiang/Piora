"use client";

import { useState, useEffect } from "react";
import { useI18n } from "@/hooks/useI18n";
import { modelProviderDisplayName } from "@/lib/model-catalog-client";
import { ModelErrorText } from "../ModelErrorText";
import { SettingsRow, SettingsSection, SettingsSwitch } from "../settings/SettingsPrimitives";
import styles from "../settings/SettingsPrimitives.module.css";
import type {
  VisionAgentConfigState,
  VisionAgentModelOption,
  VisionAgentResponse,
  VisionAgentTestState,
} from "./types";

function visualModelValue(model: Pick<VisionAgentModelOption, "provider" | "modelId">): string {
  return JSON.stringify([model.provider, model.modelId]);
}

export function VisionAgentDetail({ cwd }: { cwd?: string }) {
  const { t } = useI18n();
  const [config, setConfig] = useState<VisionAgentConfigState>({ enabled: false, provider: null, modelId: null });
  const [models, setModels] = useState<VisionAgentModelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testState, setTestState] = useState<VisionAgentTestState>({ phase: "idle" });

  useEffect(() => {
    let active = true;
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : "";
    fetch(`/api/vision-agent${query}`)
      .then(async (response) => {
        const body = await response.json() as VisionAgentResponse;
        if (!active) return;
        if (body.config) setConfig(body.config);
        setModels(Array.isArray(body.models) ? body.models : []);
        if (!response.ok || body.error) setError(body.error ?? `HTTP ${response.status}`);
      })
      .catch((loadError) => { if (active) setError(String(loadError)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [cwd]);

  const selectedValue = config.provider && config.modelId
    ? visualModelValue({ provider: config.provider, modelId: config.modelId })
    : "";
  const selectedIsAvailable = models.some((model) => visualModelValue(model) === selectedValue);
  const staleSelected = selectedValue && !selectedIsAvailable
    ? { provider: config.provider!, modelId: config.modelId!, name: t("models.visualModelUnavailable") }
    : null;

  const save = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const response = await fetch("/api/vision-agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...config, ...(cwd ? { cwd } : {}) }),
      });
      const body = await response.json() as { config?: VisionAgentConfigState; error?: string };
      if (!response.ok || body.error || !body.config) throw new Error(body.error ?? `HTTP ${response.status}`);
      setConfig(body.config);
      window.dispatchEvent(new Event("piora:vision-agent-changed"));
      setSaved(true);
      setTimeout(() => setSaved(false), 2_000);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    if (!config.provider || !config.modelId) return;
    setTestState({ phase: "testing" });
    setError(null);
    try {
      const response = await fetch("/api/vision-agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...config, ...(cwd ? { cwd } : {}) }),
      });
      const body = await response.json() as { ok?: boolean; latencyMs?: number; observation?: string; error?: string };
      if (!response.ok || !body.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
      setTestState({ phase: "success", latencyMs: body.latencyMs ?? 0, observation: body.observation ?? "" });
    } catch (testError) {
      setTestState({ phase: "error", message: testError instanceof Error ? testError.message : String(testError) });
    }
  };

  if (loading) {
    return <div style={{ color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>{t("i18n.loading")}</div>;
  }

  return (
    <SettingsSection title={t("models.visualAgent")}>
        <SettingsRow title={t("models.visualAgentEnable")} description={t("models.visualAgentEnableHint")}>
          <SettingsSwitch checked={config.enabled} label={t("models.visualAgentEnable")} disabled={saving}
            onToggle={() => setConfig(current => ({ ...current, enabled: !current.enabled }))} />
        </SettingsRow>
        <SettingsRow title={t("models.visualModel")} description={t("models.visualAgentSubtitle")}>
          <select
            aria-label={t("models.visualModel")}
            value={selectedValue}
            disabled={saving || testState.phase === "testing"}
            onChange={(event) => {
              setTestState({ phase: "idle" });
              setSaved(false);
              if (!event.target.value) {
                setConfig((current) => ({ ...current, provider: null, modelId: null }));
                return;
              }
              const [provider, modelId] = JSON.parse(event.target.value) as [string, string];
              setConfig((current) => ({ ...current, provider, modelId }));
            }}
            className={styles.select}
          >
            <option value="">{t("models.visualModelSelect")}</option>
            {staleSelected && (
              <option disabled value={visualModelValue(staleSelected)}>{modelProviderDisplayName(staleSelected, models)} · {staleSelected.modelId} ({staleSelected.name})</option>
            )}
            {models.map((model) => (
              <option key={visualModelValue(model)} value={visualModelValue(model)}>
                {modelProviderDisplayName(model)} · {model.name || model.modelId} ({model.modelId})
              </option>
            ))}
          </select>
        </SettingsRow>

      {error && <div role="alert" style={{ color: "#dc2626", fontSize: "var(--text-sm)" }}>{<ModelErrorText value={error} />}</div>}
      {testState.phase === "success" && <div role="status" style={{ color: "#15803d", fontSize: "var(--text-xs)", lineHeight: 1.5 }}>{t("models.visualAgentTestSuccess", { latency: testState.latencyMs })} · {testState.observation}</div>}
      {testState.phase === "error" && <div role="alert" style={{ color: "#dc2626", fontSize: "var(--text-xs)" }}>{<ModelErrorText value={testState.message} />}</div>}
      <div className={styles.row}>
        <div className={styles.rowCopy}>
          {models.length === 0 && <p className={styles.rowDescription}>{t("models.visualModelEmpty")}</p>}
          <p className={styles.rowDescription}>{t("models.visualAgentRoutingHint")}</p>
          <p className={styles.rowDescription}>{t("models.visualAgentPrivacyHint")}</p>
        </div>
        <div className={styles.rowControl}>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || saved || !!staleSelected || (config.enabled && !selectedIsAvailable)}
          className={styles.buttonPrimary}
        >
          {saved ? t("i18n.saved") : saving ? t("i18n.saving") : t("models.visualAgentSave")}
        </button>
        <button
          type="button"
          onClick={() => void test()}
          disabled={!selectedValue || !selectedIsAvailable || testState.phase === "testing"}
          className={styles.button}
        >
          {testState.phase === "testing" ? t("models.visualAgentTesting") : t("models.visualAgentTest")}
        </button>
        </div>
      </div>
    </SettingsSection>
  );
}
