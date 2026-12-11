"use client";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useReplyDraft } from "@/hooks/useReplyDraft";
import { modelProviderDisplayName, type ModelCatalogEntry } from "@/lib/model-catalog-client";
import { AliIcon } from "./AliIcon";
import { defaultReplySettings, REPLY_DEFAULT_PROMPT, REPLY_MAX_PROMPT, unicodeLength, type ReplyResult } from "@/lib/reply-suggestions";
import { readReplySettings, saveReplySettings } from "@/lib/reply-suggestions-settings";
import { ReplySuggestionBar, replyErrorKey } from "./ReplySuggestionBar";
import { SettingsModal, SettingsRow, SettingsSwitch } from "./settings/SettingsPrimitives";
import primitiveStyles from "./settings/SettingsPrimitives.module.css";
import styles from "./ReplySuggestionBar.module.css";
import settingsStyles from "./SettingsDialog.module.css";

export function ReplySuggestionsSettings({ cwd, compact = false }: { cwd?: string; compact?: boolean }) {
  const { t, locale } = useI18n();
  const [config, setConfig] = useState(defaultReplySettings);
  const [models, setModels] = useState<ModelCatalogEntry[]>([]), [filter, setFilter] = useState("");
  const [modelsError, setModelsError] = useState(false), [catalogAttempt, setCatalogAttempt] = useState(0);
  const [status, setStatus] = useState("");
  const [sample, setSample] = useState(() => t("reply.sampleText"));
  const [preview, setPreview] = useState<{ key: string; result?: ReplyResult; error?: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const draft = useReplyDraft(() => ({ value: "", spans: [] }));
  const modelValue = config.model ? JSON.stringify(config.model) : "session";
  const selectedModelLabel = config.model
    ? `${modelProviderDisplayName(config.model, models)}/${config.model.modelId}`
    : t("reply.followSession");
  const available = models.some((m) => m.id === config.model?.modelId && m.provider === config.model.provider);
  const previewHelp = t(config.model ? "reply.previewHelp" : "reply.previewChooseModel");
  const validPrompt = !!config.systemPrompt.trim() && unicodeLength(config.systemPrompt) <= REPLY_MAX_PROMPT;
  const testKey = JSON.stringify([config.model, config.systemPrompt, sample, cwd, locale]);
  const currentTestKey = useRef(testKey); currentTestKey.current = testKey;
  useEffect(() => { setConfig(readReplySettings()); }, []);
  useEffect(() => {
    const controller = new AbortController(); setModelsError(false); setModels([]);
    void fetch(`/api/models${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`, { signal: controller.signal }).then(async (res) => {
      const data = await res.json(); if (!res.ok || !Array.isArray(data.modelList)) throw new Error();
      if (!controller.signal.aborted) { setModels(data.modelList); setModelsError(!!data.modelError); }
    }).catch(() => { if (!controller.signal.aborted) setModelsError(true); });
    return () => controller.abort();
  }, [cwd, catalogAttempt]);
  useEffect(() => { abort.current?.abort(); setTesting(false); return () => abort.current?.abort(); }, [testKey]);
  const test = async () => {
    abort.current?.abort(); const controller = new AbortController(); abort.current = controller;
    setTesting(true); setPreview(null); draft.reset({ value: "", spans: [] });
    try {
      const res = await fetch("/api/reply-suggestions/preview", { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal, body: JSON.stringify({ source: sample, model: config.model, systemPrompt: config.systemPrompt, cwd, locale }) });
      const data = await res.json();
      if (!controller.signal.aborted && testKey === currentTestKey.current) setPreview(res.ok ? { key: testKey, result: data } : { key: testKey, error: data.code ?? "provider_error" });
    } catch { if (!controller.signal.aborted) setPreview({ key: testKey, error: "network_error" }); }
    finally { if (abort.current === controller) setTesting(false); }
  };
  const candidates = models.filter((m) => `${m.provider} ${m.providerName ?? ""} ${m.name} ${m.id}`.toLowerCase().includes(filter.toLowerCase()));
  const providers = [...new Set(candidates.map((m) => m.provider))];
  const providerLabels = new Map(models.map((model) => [model.provider, modelProviderDisplayName(model)]));
  if (compact) {
    const canSaveCompact = validPrompt;
    const toggleCompact = () => {
      const next = { ...config, enabled: !config.enabled };
      setConfig(next);
      setStatus("");
      try { saveReplySettings(next); } catch { setStatus("reply.saveFailed"); }
    };
    return (
      <>
        <SettingsRow
          title={t("reply.title")}
          description={t("reply.description")}
          badge={config.enabled ? selectedModelLabel : undefined}
          settingsId="conversation.replySuggestions"
          descriptionId="reply-compact-desc"
        >
          <select
            className={primitiveStyles.select}
            aria-label={t("reply.model")}
            value={modelValue}
            onChange={(e) => {
              const model = e.target.value === "session" ? null : JSON.parse(e.target.value);
              const next = { ...config, model };
              setConfig(next);
              setStatus("");
              try { saveReplySettings(next); } catch { setStatus("reply.saveFailed"); }
            }}
          >
            <option value="session">{t("reply.followSession")}</option>
            {config.model && !available && <option value={modelValue}>{selectedModelLabel}{` — ${t("reply.unavailable")}`}</option>}
            {[...providerLabels.keys()].map((provider) => (
              <optgroup key={provider} label={providerLabels.get(provider)}>
                {models.filter((m) => m.provider === provider).map((m) => (
                  <option key={m.id} value={JSON.stringify({ provider, modelId: m.id })}>{m.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
          <button type="button" className={primitiveStyles.button} onClick={() => setModalOpen(true)}>
            {t("settings.editAction")}
          </button>
          <SettingsSwitch
            checked={config.enabled}
            label={t("reply.enable")}
            describedBy="reply-compact-desc"
            onToggle={toggleCompact}
          />
        </SettingsRow>
        <SettingsModal
          open={modalOpen}
          title={t("reply.title")}
          description={t("reply.description")}
          closeLabel={t("settings.closeAction")}
          onClose={() => setModalOpen(false)}
          footer={
            <>
              <button type="button" className={primitiveStyles.button} onClick={() => { setConfig({ ...config, systemPrompt: REPLY_DEFAULT_PROMPT }); setStatus(""); }}>
                {t("reply.restore")}
              </button>
              <div className={primitiveStyles.modalActions}>
                {status === "reply.saved" ? <span className={primitiveStyles.statusText}>{t("reply.saved")}</span> : null}
                {status === "reply.saveFailed" ? <span className={primitiveStyles.statusError}>{t("reply.saveFailed")}</span> : null}
                <button
                  type="button"
                  aria-label={t("reply.save")}
                  className={primitiveStyles.buttonPrimary}
                  disabled={!canSaveCompact}
                  onClick={() => { try { saveReplySettings(config); setStatus("reply.saved"); } catch { setStatus("reply.saveFailed"); } }}
                >
                  {t("reply.save")}
                </button>
              </div>
            </>
          }
        >
          <div className={styles.settingsBody}>
            <div className={styles.field}>
              <label htmlFor="reply-model-filter">{t("reply.model")}</label>
              <input id="reply-model-filter" type="search" value={filter} placeholder={t("reply.searchModels")} aria-label={t("reply.searchModels")} onChange={(e) => setFilter(e.target.value)} />
              <select aria-label={t("reply.model")} value={modelValue} onChange={(e) => { setConfig({ ...config, model: e.target.value === "session" ? null : JSON.parse(e.target.value) }); setStatus(""); }}>
                <option value="session">{t("reply.followSession")}</option>
                {config.model && !candidates.some((m) => m.id === config.model?.modelId && m.provider === config.model.provider) && <option value={modelValue}>{selectedModelLabel}{!available ? ` — ${t("reply.unavailable")}` : ""}</option>}
                {providers.map((provider) => <optgroup key={provider} label={providerLabels.get(provider)}>{candidates.filter((m) => m.provider === provider).map((m) => <option key={m.id} value={JSON.stringify({ provider, modelId: m.id })}>{m.name} · {m.id}</option>)}</optgroup>)}
              </select>
              {(modelsError || (config.model && !available)) && <small>{t("reply.unavailable")} <button type="button" className={styles.action} onClick={() => setCatalogAttempt((n) => n + 1)}>{t("reply.retry")}</button></small>}
            </div>
            <label className={styles.field}>
              <span>{t("reply.prompt")} ({unicodeLength(config.systemPrompt).toLocaleString()} / 8,000)</span>
              <small>{t("reply.promptHelp")}</small>
              <textarea aria-label={t("reply.prompt")} value={config.systemPrompt} onChange={(e) => { setConfig({ ...config, systemPrompt: e.target.value }); setStatus(""); }} />
            </label>
            {!validPrompt && <p role="status" className={styles.note}>{t("reply.invalid")}</p>}
            <details className={styles.test}><summary>{t("reply.preview")}</summary><div className={styles.settingsBody}>
              <p className={styles.note}>{previewHelp}</p>
              <label className={styles.field}><span>{t("reply.sample")}</span><textarea value={sample} onChange={(e) => setSample(e.target.value)} /></label>
              <div><button type="button" className={primitiveStyles.button} disabled={testing || !available || !validPrompt || !sample.trim() || unicodeLength(sample) > 24_000} onClick={() => void test()}>{t("reply.test")}</button></div>
              {preview && preview.key !== testKey && <p role="status" className={styles.note}>{t("reply.stalePreview")}</p>}
              {preview?.key === testKey && <div>
                {preview.error && <p role="alert" className={styles.note}>{t(replyErrorKey(preview.error))}</p>}
                {preview.result?.groups.length === 0 && <p role="status" className={styles.note}>{t("reply.empty")}</p>}
                <ReplySuggestionBar preview sourceKey={testKey} result={preview.result} draft={draft.draft} onChange={(next) => draft.commit(next)} />
              </div>}
              <textarea className={styles.previewDraft} aria-label={t("reply.previewDraft")} placeholder={t("reply.previewDraft")} value={draft.draft.value} onChange={(e) => draft.setValue(e.target.value)} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.nativeEvent.isComposing) { e.preventDefault(); draft.undo(e.shiftKey); } }} />
            </div></details>
          </div>
        </SettingsModal>
      </>
    );
  }
  return <section className={settingsStyles.promptCard} aria-labelledby="reply-settings-heading">
    <header className={settingsStyles.promptCardHeader}><h3 data-settings-id="conversation.replySuggestions" id="reply-settings-heading">{t("reply.title")}</h3><p>{t("reply.description")}</p></header>
    <div className={`${settingsStyles.promptCardBody} ${styles.settingsBody}`}>
      <label className={styles.toggle}><input type="checkbox" checked={config.enabled} onChange={(e) => { setConfig({ ...config, enabled: e.target.checked }); setStatus(""); }} />{t("reply.enable")}</label>
      <p className={styles.note}>{t("reply.local")}</p>
      <div className={styles.field}>
        <label htmlFor="reply-model-filter">{t("reply.model")}</label>
        <input id="reply-model-filter" type="search" value={filter} placeholder={t("reply.searchModels")} aria-label={t("reply.searchModels")} onChange={(e) => setFilter(e.target.value)} />
        <select aria-label={t("reply.model")} value={modelValue} onChange={(e) => { setConfig({ ...config, model: e.target.value === "session" ? null : JSON.parse(e.target.value) }); setStatus(""); }}>
          <option value="session">{t("reply.followSession")}</option>
          {config.model && !candidates.some((m) => m.id === config.model?.modelId && m.provider === config.model.provider) && <option value={modelValue}>{selectedModelLabel}{!available ? ` — ${t("reply.unavailable")}` : ""}</option>}
          {providers.map((provider) => <optgroup key={provider} label={providerLabels.get(provider)}>{candidates.filter((m) => m.provider === provider).map((m) => <option key={m.id} value={JSON.stringify({ provider, modelId: m.id })}>{m.name} · {m.id}</option>)}</optgroup>)}
        </select>
        {(modelsError || (config.model && !available)) && <small>{t("reply.unavailable")} <button type="button" className={styles.action} onClick={() => setCatalogAttempt((n) => n + 1)}>{t("reply.retry")}</button></small>}
      </div>
      <label className={styles.field}><span>{t("reply.prompt")}</span><small>{t("reply.promptHelp")}</small><textarea aria-label={t("reply.prompt")} value={config.systemPrompt} onChange={(e) => { setConfig({ ...config, systemPrompt: e.target.value }); setStatus(""); }} /></label>
      <div className={styles.footer}><span>{unicodeLength(config.systemPrompt).toLocaleString()} / 8,000</span><div className={styles.actions}>
        <button type="button" className={settingsStyles.secondaryButton} onClick={() => { setConfig({ ...config, systemPrompt: REPLY_DEFAULT_PROMPT }); setStatus(""); }}>{t("reply.restore")}</button>
        <button type="button" aria-label={t("reply.save")} className={settingsStyles.primaryButton} disabled={!validPrompt} onClick={() => { try { saveReplySettings(config); setStatus("reply.saved"); } catch { setStatus("reply.saveFailed"); } }}>{status === "reply.saved" ? <><AliIcon name="check" size={14} />{t("reply.saved")}</> : t("reply.save")}</button>
      </div></div>
      {status && <div role={status === "reply.saveFailed" ? "alert" : "status"} className={styles.saveFeedback} data-state={status === "reply.saved" ? "saved" : "error"}>
        <AliIcon name={status === "reply.saved" ? "check" : "alert"} size={16} />
        <span>{t(status === "reply.saved" ? "reply.savedDetail" : "reply.saveFailed")}</span>
      </div>}
      {!validPrompt && <p role="status" className={styles.note}>{t("reply.invalid")}</p>}
      <details className={styles.test}><summary>{t("reply.preview")}</summary><div className={styles.settingsBody}>
        <p className={styles.note}>{previewHelp}</p>
        <label className={styles.field}><span>{t("reply.sample")}</span><textarea value={sample} onChange={(e) => setSample(e.target.value)} /></label>
        <div><button type="button" className={settingsStyles.secondaryButton} disabled={testing || !available || !validPrompt || !sample.trim() || unicodeLength(sample) > 24_000} onClick={() => void test()}>{t("reply.test")}</button></div>
        {preview && preview.key !== testKey && <p role="status" className={styles.note}>{t("reply.stalePreview")}</p>}
        {preview?.key === testKey && <div>
          {preview.error && <p role="alert" className={styles.note}>{t(replyErrorKey(preview.error))}</p>}
          {preview.result?.groups.length === 0 && <p role="status" className={styles.note}>{t("reply.empty")}</p>}
          <ReplySuggestionBar preview sourceKey={testKey} result={preview.result} draft={draft.draft} onChange={(next) => draft.commit(next)} />
        </div>}
        <textarea className={styles.previewDraft} aria-label={t("reply.previewDraft")} placeholder={t("reply.previewDraft")} value={draft.draft.value} onChange={(e) => draft.setValue(e.target.value)} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.nativeEvent.isComposing) { e.preventDefault(); draft.undo(e.shiftKey); } }} />
      </div></details>
    </div>
  </section>;
}
