"use client";

import { useCustomThreeScript } from "@/hooks/useCustomThreeScript";
import { useI18n } from "@/hooks/useI18n";
import type { CustomThreeScriptErrorCode } from "@/lib/three-wallpaper/custom-script/runtime-pack";
import {
  CUSTOM_THREE_SCRIPT_API_GUIDE_EN,
  CUSTOM_THREE_SCRIPT_API_GUIDE_ZH,
} from "@/lib/three-wallpaper/custom-script/sample-template";
import styles from "./CustomThreeScriptSettings.module.css";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

const ERROR_KEYS: Record<CustomThreeScriptErrorCode, string> = {
  "empty-file": "background.customScript.error.empty",
  "file-too-large": "background.customScript.error.size",
  "unsupported-extension": "background.customScript.error.extension",
  "invalid-source": "background.customScript.error.source",
  "storage-unavailable": "background.customScript.error.storage",
};

export function CustomThreeScriptSettings({
  hasBackground = true,
  motionEnabled,
}: {
  hasBackground?: boolean;
  motionEnabled: boolean;
}) {
  const { locale, t } = useI18n();

  const {
    hydrated,
    busy,
    enabled,
    hasScript,
    name,
    bytes,
    runtimeStatus,
    runtimeMessage,
    storageError,
    importFile,
    setEnabled,
    removeScript,
    downloadSampleTemplate,
  } = useCustomThreeScript();

  const status = !hasScript ? "empty" : !enabled ? "disabled"
    : !hasBackground || !motionEnabled ? "paused" : runtimeStatus;

  return (
    <div className={styles.card} data-custom-three-settings="true">
      <div className={styles.header}>
        <div>
          <h4 className={styles.title}>{t("background.customScript.title")}</h4>
          <p className={styles.subtitle}>{t("background.customScript.hint")}</p>
        </div>
        <span className={styles.badge} data-status={status} role="status">
          {t(`background.customScript.status.${status}`)}
        </span>
      </div>

      {hasScript ? (
        <div className={styles.meta}>
          <span className={styles.fileName} data-custom-three-name="true">{name}</span>
          <span>{formatBytes(bytes)}</span>
        </div>
      ) : null}

      <div className={styles.actions}>
        <label className={styles.fileLabel} data-disabled={!hydrated || busy ? "true" : "false"}>
          {t(hasScript ? "background.customScript.replace" : "background.customScript.import")}
          <input
            className={styles.fileInput}
            type="file"
            accept=".js,.mjs,text/javascript,application/javascript"
            disabled={!hydrated || busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) void importFile(file);
              event.currentTarget.value = "";
            }}
          />
        </label>

        <button
          type="button"
          className={styles.button}
          disabled={busy}
          onClick={downloadSampleTemplate}
        >
          {t("background.customScript.download")}
        </button>

        {hasScript ? (
          <button
            type="button"
            className={styles.button}
            disabled={!hydrated || busy}
            onClick={() => void removeScript()}
          >
            {t("background.customScript.remove")}
          </button>
        ) : null}
      </div>

      {hasScript ? (
        <label className={styles.toggle}>
          <input
            type="checkbox"
            checked={enabled}
            disabled={!hydrated || busy}
            onChange={(event) => setEnabled(event.currentTarget.checked)}
          />
          {t("background.customScript.enable")}
        </label>
      ) : null}

      {enabled && (!motionEnabled || !hasBackground) ? (
        <p className={styles.hint}>
          {t(hasBackground ? "background.customScript.motionOff" : "background.customScript.chooseBackground")}
        </p>
      ) : null}

      {storageError ? (
        <p className={styles.error} role="alert">{t(ERROR_KEYS[storageError])}</p>
      ) : null}

      {enabled && runtimeMessage ? (
        <p className={styles.error} role="alert" data-custom-three-error="true">
          {runtimeMessage}
        </p>
      ) : null}

      <details className={styles.apiDetails}>
        <summary>{t("background.customScript.guide")}</summary>
        <pre className={styles.apiPre}>
          {locale === "zh-CN" ? CUSTOM_THREE_SCRIPT_API_GUIDE_ZH : CUSTOM_THREE_SCRIPT_API_GUIDE_EN}
        </pre>
      </details>
    </div>
  );
}
