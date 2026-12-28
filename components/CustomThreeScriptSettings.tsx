"use client";

import { useState } from "react";
import { useCustomThreeScript } from "@/hooks/useCustomThreeScript";
import { useI18n } from "@/hooks/useI18n";
import type { CustomThreeScriptErrorCode } from "@/lib/three-wallpaper/custom-script/runtime-pack";
import {
  CUSTOM_THREE_SCRIPT_API_GUIDE_EN,
  CUSTOM_THREE_SCRIPT_API_GUIDE_ZH,
} from "@/lib/three-wallpaper/custom-script/sample-template";
import { DirectoryPicker } from "./DirectoryPicker";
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
  generatedSelected = false,
  motionEnabled,
}: {
  hasBackground?: boolean;
  generatedSelected?: boolean;
  motionEnabled: boolean;
}) {
  const { locale, t } = useI18n();
  const [directoryPickerOpen, setDirectoryPickerOpen] = useState(false);

  const {
    hydrated,
    busy,
    enabled,
    hasScript,
    name,
    title,
    sourceDirectory,
    bytes,
    folderDirectory,
    folderEntries,
    folderSkippedCount,
    folderLoading,
    folderError,
    runtimeStatus,
    runtimeMessage,
    storageError,
    importFile,
    setEnabled,
    removeScript,
    setFolderDirectory,
    refreshFolder,
    selectFolderTheme,
    downloadSampleTemplate,
  } = useCustomThreeScript();

  const status = !hasScript ? "empty" : !enabled ? "disabled"
    : !hasBackground || !motionEnabled || generatedSelected ? "paused" : runtimeStatus;

  async function handleChooseFolder() {
    if (!hydrated || busy) return;
    const nativePicker = window.piDesktop?.selectDirectory;
    if (nativePicker) {
      try {
        const selected = await nativePicker();
        if (selected) void setFolderDirectory(selected);
      } catch {
        setDirectoryPickerOpen(true);
      }
      return;
    }
    setDirectoryPickerOpen(true);
  }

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
          {title && title !== name ? <span className={styles.scriptTitle}>{title}</span> : null}
          <span>{formatBytes(bytes)}</span>
        </div>
      ) : null}

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.button}
          data-custom-three-choose-folder="true"
          disabled={!hydrated || busy}
          onClick={() => void handleChooseFolder()}
        >
          {t(folderDirectory ? "background.customScript.changeFolder" : "background.customScript.chooseFolder")}
        </button>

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

      {folderDirectory ? (
        <div className={styles.folderSection} data-custom-three-folder="true">
          <div className={styles.folderHeader}>
            <div className={styles.folderPathWrap}>
              <span className={styles.folderLabel}>{t("background.customScript.folderLabel")}</span>
              <span className={styles.folderPath} title={folderDirectory} data-custom-three-folder-path="true">
                {folderDirectory}
              </span>
            </div>
            <div className={styles.folderActions}>
              <button
                type="button"
                className={styles.smallButton}
                disabled={busy || folderLoading}
                onClick={() => void refreshFolder()}
              >
                {t("background.customScript.refreshFolder")}
              </button>
              <button
                type="button"
                className={styles.smallButton}
                disabled={busy}
                onClick={() => void setFolderDirectory(null)}
              >
                {t("background.customScript.clearFolder")}
              </button>
            </div>
          </div>

          {folderLoading ? (
            <p className={styles.hint}>{t("background.customScript.folderLoading")}</p>
          ) : folderError ? (
            <p className={styles.error} role="alert" data-custom-three-folder-error="true">
              {folderError}
            </p>
          ) : folderEntries.length === 0 ? (
            <p className={styles.hint}>{t("background.customScript.folderEmpty")}</p>
          ) : (
            <div className={styles.themeList} role="list" data-custom-three-folder-list="true">
              {folderEntries.map((entry) => {
                const isSelected = hasScript
                  && name === entry.fileName
                  && (!sourceDirectory || sourceDirectory === folderDirectory);
                return (
                  <button
                    key={entry.fileName}
                    type="button"
                    role="listitem"
                    className={styles.themeItem}
                    data-active={isSelected ? "true" : "false"}
                    data-custom-three-theme-item={entry.fileName}
                    disabled={busy}
                    onClick={() => void selectFolderTheme(entry.fileName)}
                  >
                    <div className={styles.themeItemTop}>
                      <span className={styles.themeTitle}>{entry.title}</span>
                      <span className={styles.themeRight}>
                        {isSelected ? (
                          <span className={styles.activeTag}>{t("background.customScript.folderActive")}</span>
                        ) : null}
                        <span className={styles.themeSize}>{formatBytes(entry.bytes)}</span>
                      </span>
                    </div>
                    <span className={styles.themeFileName}>{entry.fileName}</span>
                    {entry.description ? (
                      <span className={styles.themeDescription}>{entry.description}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}

          {folderSkippedCount > 0 ? (
            <p className={styles.hint}>
              {t("background.customScript.folderSkipped", { count: folderSkippedCount })}
            </p>
          ) : null}
        </div>
      ) : null}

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

      {enabled && generatedSelected ? <p className={styles.hint}>{t("themeMaker.scriptPaused")}</p>
        : enabled && (!motionEnabled || !hasBackground) ? (
        <p className={styles.hint}>
          {t(hasBackground ? "background.customScript.motionOff" : "background.customScript.chooseBackground")}
        </p>
      ) : null}

      {storageError ? (
        <p className={styles.error} role="alert">{t(ERROR_KEYS[storageError])}</p>
      ) : null}

      {enabled && !generatedSelected && runtimeMessage ? (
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

      {directoryPickerOpen ? (
        <DirectoryPicker
          busy={busy}
          error={folderError}
          onCancel={() => setDirectoryPickerOpen(false)}
          onSelect={(selectedPath) => {
            setDirectoryPickerOpen(false);
            void setFolderDirectory(selectedPath);
          }}
        />
      ) : null}
    </div>
  );
}
