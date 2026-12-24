"use client";

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  readPromptOptimizerModel,
  readPromptOptimizerSystemPrompt,
} from "@/lib/prompt-optimizer-settings";
import { AliIcon } from "./AliIcon";
import styles from "./RoomSettingsDialog.module.css";

interface Props {
  label: string;
  help: string;
  purpose: string;
  value: string;
  onChange: (value: string) => void;
  cwd?: string;
  rows?: number;
  maxLength?: number;
  placeholder?: string;
  className?: string;
}

interface ModelsPayload {
  modelList?: Array<{ provider: string; id: string }>;
  defaultModel?: { provider: string; modelId: string } | null;
}

export function AITextAreaField({ label, help, purpose, value, onChange, cwd, rows = 3, maxLength, placeholder, className = "" }: Props) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const optimize = async () => {
    const source = value.trim();
    if (!source || loading) return;
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const modelsResponse = await fetch(`/api/models${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`, { cache: "no-store" });
      const models = await modelsResponse.json() as ModelsPayload;
      const configured = readPromptOptimizerModel(window.localStorage);
      const selected = configured && models.modelList?.some((model) => model.provider === configured.provider && model.id === configured.modelId)
        ? configured
        : models.defaultModel;
      if (!selected) throw new Error(t("roomSettings.noModel"));
      const baseInstructions = readPromptOptimizerSystemPrompt(window.localStorage);
      const response = await fetch("/api/prompts/optimize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt: source,
          provider: selected.provider,
          modelId: selected.modelId,
          cwd,
          systemPrompt: `${baseInstructions}\n\n${t("roomSettings.optimizePrompt", { purpose })}`,
        }),
      });
      const data = await response.json().catch(() => ({})) as { optimizedPrompt?: string; error?: string };
      if (!response.ok || !data.optimizedPrompt?.trim()) throw new Error(data.error || t("roomSettings.optimizeError"));
      setPreview(data.optimizedPrompt.trim());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  };

  return <label className={`${styles.field}${className ? ` ${className}` : ""}`}>
    <span className={styles.aiFieldHeading}><span>{label}</span><button type="button" aria-label={t("roomSettings.optimizeLabel", { label })} disabled={!value.trim() || loading} onClick={() => { void optimize(); }}>
      <AliIcon name="sparkles" size={13} />{loading ? t("roomSettings.optimizing") : t("roomSettings.optimize")}
    </button></span>
    <small>{help}</small>
    <textarea value={value} onChange={(event) => { onChange(event.target.value); setPreview(null); setError(null); }} rows={rows} maxLength={maxLength} placeholder={placeholder} />
    {error ? <small className={styles.aiFieldError} role="alert">{error}</small> : null}
    {preview ? <div className={styles.aiPreview}>
      <div><AliIcon name="sparkles" size={13} /><strong>{t("roomSettings.preview")}</strong></div>
      <p>{preview}</p>
      <div className={styles.aiPreviewActions}>
        <button type="button" onClick={() => setPreview(null)}>{t("roomSettings.keep")}</button>
        <button type="button" className={styles.primary} onClick={() => { onChange(preview); setPreview(null); }}>{t("roomSettings.accept")}</button>
      </div>
    </div> : null}
  </label>;
}
