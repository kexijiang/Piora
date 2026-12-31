"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import { requestConfirmation } from "../ConfirmDialog";
import { ModelErrorText } from "../ModelErrorText";
import { inputStyle, SecretTextInput, SectionTitle } from "./FormFields";
import type { ApiKeyProvider, ModelTestState } from "./types";

type VertexAuthMethod = "api-key" | "service-account" | "adc";

interface VertexConfigSummary {
  method: VertexAuthMethod;
  project: string;
  location: string;
  credentialsPath: string;
  inferredProject?: string;
  envProject?: string;
  envLocation?: string;
  envCredentialsPath?: string;
  hasStoredKey: boolean;
  hasLegacyMarkerKey: boolean;
  defaultAdcExists: boolean;
}

interface VertexStatusResponse {
  configured?: boolean;
  sampleModelId?: string;
  vertexConfig?: VertexConfigSummary;
}

const LOCATION_PRESETS = ["global", "us-central1", "us-east5", "europe-west4", "asia-northeast1"] as const;

export function GoogleVertexAuthForm({
  provider,
  onRefresh,
}: {
  provider: ApiKeyProvider;
  onRefresh: () => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === "zh-CN";
  const methodId = useId();
  const credentialsId = useId();
  const projectId = useId();
  const locationId = useId();
  const locationListId = useId();

  const [method, setMethod] = useState<VertexAuthMethod>("api-key");
  const [apiKey, setApiKey] = useState("");
  const [project, setProject] = useState("");
  const [location, setLocation] = useState("global");
  const [credentialsPath, setCredentialsPath] = useState("");
  const [summary, setSummary] = useState<VertexConfigSummary | null>(null);
  const [sampleModelId, setSampleModelId] = useState<string>("gemini-3.8-flash");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedOk, setSavedOk] = useState(false);
  const [testState, setTestState] = useState<ModelTestState>({ phase: "idle" });
  const testRequestRef = useRef(0);

  const loadSummary = useCallback(async () => {
    try {
      const response = await fetch(`/api/auth/api-key/${encodeURIComponent(provider.id)}`, { cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json() as VertexStatusResponse;
      if (data.sampleModelId) setSampleModelId(data.sampleModelId);
      if (data.vertexConfig) {
        setSummary(data.vertexConfig);
        setMethod(data.vertexConfig.method);
        setProject(data.vertexConfig.project || data.vertexConfig.inferredProject || "");
        setLocation(data.vertexConfig.location || "global");
        setCredentialsPath(data.vertexConfig.credentialsPath || "");
      }
    } catch {
      // Keep default form values when status lookup fails.
    }
  }, [provider.id]);

  useEffect(() => {
    setApiKey("");
    setError(null);
    setSavedOk(false);
    setTestState({ phase: "idle" });
    void loadSummary();
  }, [provider.id, loadSummary]);

  const canSave = method === "api-key"
    ? Boolean(apiKey.trim())
    : method === "service-account"
      ? Boolean(credentialsPath.trim())
      : Boolean(project.trim() || summary?.inferredProject);

  const handleSave = useCallback(async () => {
    if (!canSave || saving) return;
    setSaving(true);
    setError(null);
    setSavedOk(false);
    setTestState({ phase: "idle" });
    try {
      const payload = method === "api-key"
        ? { method, apiKey: apiKey.trim() }
        : method === "service-account"
          ? {
              method,
              credentialsPath: credentialsPath.trim(),
              project: project.trim(),
              location: location.trim() || "global",
            }
          : {
              method,
              project: project.trim(),
              location: location.trim() || "global",
            };
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(provider.id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json() as { success?: boolean; error?: string; vertexConfig?: VertexConfigSummary };
      if (!res.ok || data.error) {
        setError(data.error ?? `HTTP ${res.status}`);
      } else {
        setApiKey("");
        if (data.vertexConfig) {
          setSummary(data.vertexConfig);
          setMethod(data.vertexConfig.method);
          setProject(data.vertexConfig.project || data.vertexConfig.inferredProject || "");
          setLocation(data.vertexConfig.location || "global");
          setCredentialsPath(data.vertexConfig.credentialsPath || "");
        }
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 2000);
        onRefresh();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }, [apiKey, canSave, credentialsPath, location, method, onRefresh, project, provider.id, saving]);

  const handleRemove = useCallback(async () => {
    setRemoving(true);
    setError(null);
    setTestState({ phase: "idle" });
    try {
      const res = await fetch(`/api/auth/api-key/${encodeURIComponent(provider.id)}`, { method: "DELETE" });
      const data = await res.json() as { success?: boolean; error?: string };
      if (!res.ok || data.error) {
        setError(data.error ?? `HTTP ${res.status}`);
      } else {
        onRefresh();
        void loadSummary();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRemoving(false);
    }
  }, [loadSummary, onRefresh, provider.id]);

  const handleTestConnection = useCallback(async () => {
    if (!sampleModelId || testState.phase === "testing") return;
    const requestId = ++testRequestRef.current;
    setTestState({ phase: "testing" });
    try {
      const res = await fetch("/api/models-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerName: provider.id, modelId: sampleModelId }),
      });
      const data = await res.json() as { ok?: boolean; error?: string; latencyMs?: number };
      if (requestId !== testRequestRef.current) return;
      if (res.ok && data.ok) {
        setTestState({ phase: "success", latencyMs: data.latencyMs });
      } else {
        setTestState({ phase: "error", message: data.error ?? `HTTP ${res.status}` });
      }
    } catch (cause) {
      if (requestId === testRequestRef.current) {
        setTestState({ phase: "error", message: cause instanceof Error ? cause.message : String(cause) });
      }
    }
  }, [provider.id, sampleModelId, testState.phase]);

  const fieldLabelStyle: React.CSSProperties = {
    fontSize: "var(--text-xs)",
    color: "var(--text-muted)",
    fontWeight: 500,
  };
  const hintStyle: React.CSSProperties = {
    margin: 0,
    fontSize: "var(--text-xs)",
    color: "var(--text-dim)",
    lineHeight: 1.5,
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }} data-vertex-auth-form="true">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <SectionTitle>{zh ? "Google Vertex AI 认证" : "Google Vertex AI authentication"}</SectionTitle>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span
            style={{
              width: 7,
              height: 7,
              borderRadius: "50%",
              background: provider.configured ? "#4ade80" : "var(--border)",
              display: "inline-block",
            }}
          />
          <span style={{ fontSize: "var(--text-xs)", color: provider.configured ? "#4ade80" : "var(--text-dim)" }}>
            {provider.configured ? t("i18n.configured") : t("i18n.notConfigured")}
          </span>
        </div>
      </div>

      <p style={{ margin: 0, fontSize: "var(--text-sm)", color: "var(--text-muted)", lineHeight: 1.5 }}>
        {zh
          ? "支持 Google Cloud API Key、服务账号 JSON 文件或 gcloud 应用默认凭据（ADC）。使用服务账号或 ADC 时需要配置 Project ID 与 Location。"
          : "Supports a Google Cloud API key, a Service Account JSON file, or gcloud Application Default Credentials (ADC). ADC and Service Account modes require Project ID and Location."}
      </p>

      {summary?.hasLegacyMarkerKey && (
        <div
          role="note"
          style={{
            padding: "8px 10px",
            borderRadius: "var(--radius-control)",
            background: "rgba(245,158,11,0.1)",
            border: "1px solid rgba(245,158,11,0.3)",
            color: "var(--text)",
            fontSize: "var(--text-xs)",
            lineHeight: 1.5,
          }}
        >
          {zh
            ? "检测到旧版占位密钥 gcp-vertex-credentials。建议切换到下方「服务账号 JSON（ADC）」或「gcloud 应用默认凭据」模式填写 Project ID 和 Location 并保存。"
            : "Detected legacy placeholder key gcp-vertex-credentials. Switch to Service Account JSON or gcloud ADC below, enter Project ID and Location, and save."}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <label htmlFor={methodId} style={fieldLabelStyle}>
          {zh ? "认证方式" : "Authentication method"}
        </label>
        <select
          id={methodId}
          value={method}
          onChange={(e) => {
            setMethod(e.target.value as VertexAuthMethod);
            setError(null);
            setTestState({ phase: "idle" });
          }}
          style={inputStyle}
        >
          <option value="api-key">
            {zh ? "Google Cloud API Key（无需 Project / Location）" : "Google Cloud API key (no Project / Location needed)"}
          </option>
          <option value="service-account">
            {zh ? "服务账号 JSON 文件（ADC）" : "Service account JSON file (ADC)"}
          </option>
          <option value="adc">
            {zh ? "应用默认凭据（gcloud ADC）" : "Application Default Credentials (gcloud ADC)"}
          </option>
        </select>
      </div>

      {method === "api-key" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <label style={fieldLabelStyle}>{t("models.form.secretKey")}</label>
          <SecretTextInput
            value={apiKey}
            onChange={(value) => {
              setApiKey(value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canSave) void handleSave();
            }}
            placeholder={summary?.hasStoredKey
              ? (zh ? "输入新 API Key 以替换…" : "Enter new API key to replace…")
              : "AQ.…"}
            autoComplete="off"
            spellCheck={false}
            mono
          />
          <p style={hintStyle}>
            {zh
              ? "适用于 Vertex AI Express / Google Cloud API Key，无需填写 Project ID 和 Location。"
              : "For Vertex AI Express or Google Cloud API keys; Project ID and Location are not required."}
          </p>
        </div>
      ) : (
        <>
          {method === "service-account" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label htmlFor={credentialsId} style={fieldLabelStyle}>
                {zh ? "服务账号 JSON 路径（GOOGLE_APPLICATION_CREDENTIALS）" : "Service account JSON path (GOOGLE_APPLICATION_CREDENTIALS)"}
              </label>
              <input
                id={credentialsId}
                type="text"
                value={credentialsPath}
                onChange={(e) => {
                  setCredentialsPath(e.target.value);
                  setError(null);
                }}
                placeholder={zh ? "例如 C:\\keys\\vertex-sa.json 或 ~/.config/gcloud/sa.json" : "e.g. C:\\keys\\vertex-sa.json or ~/.config/gcloud/sa.json"}
                autoComplete="off"
                spellCheck={false}
                style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
              />
              <p style={hintStyle}>
                {zh
                  ? "保存时若 Project ID 留空，将自动从该 JSON 文件的 project_id 字段推断。"
                  : "If Project ID is left blank on save, it will be inferred automatically from project_id in this JSON file."}
              </p>
            </div>
          )}

          {method === "adc" && (
            <p style={hintStyle}>
              {summary?.defaultAdcExists
                ? (zh
                    ? "已检测到本机默认 ADC 凭据文件（~/.config/gcloud/application_default_credentials.json）。"
                    : "Detected local default ADC file (~/.config/gcloud/application_default_credentials.json).")
                : (zh
                    ? "请先在终端运行 gcloud auth application-default login 生成默认凭据，或改用「服务账号 JSON 文件」。"
                    : "Run gcloud auth application-default login first, or switch to Service account JSON file.")}
            </p>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label htmlFor={projectId} style={fieldLabelStyle}>
                {zh ? "GCP Project ID" : "GCP Project ID"}
              </label>
              <input
                id={projectId}
                type="text"
                value={project}
                onChange={(e) => {
                  setProject(e.target.value);
                  setError(null);
                }}
                placeholder={summary?.inferredProject || "my-gcp-project"}
                autoComplete="off"
                spellCheck={false}
                style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
              />
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label htmlFor={locationId} style={fieldLabelStyle}>
                {zh ? "Location（区域）" : "Location (region)"}
              </label>
              <input
                id={locationId}
                type="text"
                list={locationListId}
                value={location}
                onChange={(e) => {
                  setLocation(e.target.value);
                  setError(null);
                }}
                placeholder="global"
                autoComplete="off"
                spellCheck={false}
                style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
              />
              <datalist id={locationListId}>
                {LOCATION_PRESETS.map((preset) => (
                  <option key={preset} value={preset} />
                ))}
              </datalist>
            </div>
          </div>

          <p style={hintStyle}>
            {zh
              ? "常用 Location：global、us-central1、us-east5、europe-west4、asia-northeast1。如遇 OAuth 令牌请求超时，请检查「设置 → 网络代理」。"
              : "Common locations: global, us-central1, us-east5, europe-west4, asia-northeast1. If OAuth token requests time out, check Settings → Network Proxy."}
          </p>
        </>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving || !canSave || savedOk}
          style={{
            padding: "6px 14px",
            background: savedOk ? "#16a34a" : canSave ? "var(--accent)" : "var(--bg-panel)",
            border: "none",
            borderRadius: "var(--radius-control)",
            color: (canSave || savedOk) ? "#fff" : "var(--text-dim)",
            cursor: (saving || !canSave || savedOk) ? "not-allowed" : "pointer",
            fontSize: "var(--text-sm)",
            fontWeight: 600,
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
          }}
        >
          {savedOk && <AliIcon name="check" size={12} />}
          {savedOk ? t("i18n.saved") : saving ? t("i18n.saving") : t("i18n.save")}
        </button>

        {provider.configured && sampleModelId && (
          <button
            type="button"
            onClick={() => void handleTestConnection()}
            disabled={testState.phase === "testing" || saving}
            style={{
              padding: "6px 12px",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius-control)",
              color: "var(--text)",
              cursor: testState.phase === "testing" ? "wait" : "pointer",
              fontSize: "var(--text-sm)",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
            }}
          >
            <AliIcon name="link" size={14} />
            {testState.phase === "testing" ? t("i18n.checking") : t("models.ui.testConnection")}
          </button>
        )}

        {provider.configured && provider.canRemoveStoredCredential && (
          <button
            type="button"
            onClick={async () => {
              if (!await requestConfirmation({
                title: t("models.removeConfiguration"),
                message: t("models.removeCredentialConfirm", { name: provider.displayName }),
                confirmLabel: t("models.removeConfiguration"),
                tone: "danger",
              })) return;
              void handleRemove();
            }}
            disabled={removing || saving}
            style={{
              padding: "6px 12px",
              background: "none",
              border: "1px solid rgba(239,68,68,0.3)",
              borderRadius: "var(--radius-control)",
              color: "#ef4444",
              cursor: removing ? "not-allowed" : "pointer",
              fontSize: "var(--text-sm)",
            }}
          >
            {removing ? t("i18n.removing") : t("models.removeConfiguration")}
          </button>
        )}
      </div>

      {testState.phase === "success" && (
        <div role="status" style={{ fontSize: "var(--text-sm)", color: "#15803d" }}>
          ✓ {t("models.ui.connectionPassed")}
          {testState.latencyMs != null ? ` · ${testState.latencyMs} ms` : ""}
        </div>
      )}

      {testState.phase === "error" && (
        <div role="alert" style={{ fontSize: "var(--text-sm)", color: "#f87171" }}>
          <ModelErrorText value={testState.message} />
        </div>
      )}

      {error && (
        <div role="alert" style={{ fontSize: "var(--text-sm)", color: "#f87171" }}>
          <ModelErrorText value={error} />
        </div>
      )}

      {provider.configured && !provider.canRemoveStoredCredential && (
        <p role="note" style={hintStyle}>
          {t("models.externalCredential")}
        </p>
      )}
    </div>
  );
}
