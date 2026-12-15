"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { modelProviderDisplayName, type ModelCatalogEntry } from "@/lib/model-catalog-client";
import {
  parseModelImageUnsupportedDetails,
  type ModelSettingsFocusTarget,
} from "@/lib/model-image-error";
import type { UserMessage } from "@/lib/types";
import { ActionNotice } from "../ActionNotice";
import type { ModelOption } from "./shared";
import controls from "../settings/SettingsPrimitives.module.css";
import styles from "./ImageUnsupportedNotice.module.css";

interface ImageInputActionsProps {
  models: ModelOption[];
  disabled?: boolean;
  target?: ModelSettingsFocusTarget;
  onOpenModels?: ComposerWarningProps["onOpenModels"];
  onSelectModel?: ComposerWarningProps["onSelectModel"];
  onRetry?: () => Promise<void>;
  onRemove?: () => void | Promise<void>;
  composer?: boolean;
}

function ImageInputActions({ models, disabled, target, onOpenModels, onSelectModel, onRetry, onRemove, composer }: ImageInputActionsProps) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = disabled || busy;
  const run = async (action: () => void | Promise<void>) => {
    if (locked) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {onOpenModels && (
        <button type="button" className={controls.buttonPrimary} data-image-action="open-models"
          disabled={locked} onClick={() => onOpenModels(target)}>
          {t("chat.imageUnsupported.openSettings")}
        </button>
      )}
      {onSelectModel && models.length > 0 && (
        <select
          aria-label={t("chat.imageUnsupported.switchModel")}
          data-image-action="switch-model"
          disabled={locked}
          value=""
          onChange={event => {
            const model = models.find(item => JSON.stringify([item.provider, item.modelId]) === event.target.value);
            if (!model) return;
            void run(async () => {
              const changed = await onSelectModel(model.provider, model.modelId);
              if (changed) await onRetry?.();
            });
          }}
          className={controls.select + " " + styles.switcher}
        >
          <option value="" disabled>{t("chat.imageUnsupported.switchModel")}</option>
          {models.map(item => {
            const value = JSON.stringify([item.provider, item.modelId]);
            return <option key={value} value={value}>{item.name || item.modelId} ({modelProviderDisplayName(item)})</option>;
          })}
        </select>
      )}
      {!composer && onSelectModel && !models.length && <span className={styles.muted}>{t("chat.imageUnsupported.noVisionModels")}</span>}
      {onRemove && (
        <button type="button" className={styles.remove} data-image-action={composer ? "clear-images" : "remove-and-send"}
          disabled={locked} onClick={() => void run(onRemove)}>
          {t(composer ? "chat.imageUnsupported.removeImages" : "chat.imageUnsupported.removeAndSend")}
        </button>
      )}
      {error && <div role="alert" className={styles.actionError}>{error}</div>}
    </>
  );
}

interface ComposerWarningProps {
  cwd?: string | null;
  currentModel: ModelOption;
  modelOptions: ModelOption[];
  disabled?: boolean;
  onOpenModels?: (target?: ModelSettingsFocusTarget) => void;
  onSelectModel?: (provider: string, modelId: string) => Promise<boolean> | void;
  onClearImages: () => void;
}

export function ImageUnsupportedComposerWarning({
  cwd,
  currentModel,
  modelOptions,
  disabled,
  onOpenModels,
  onSelectModel,
  onClearImages,
}: ComposerWarningProps) {
  const { t } = useI18n();
  const [fallback, setFallback] = useState<{ cwd: string | null | undefined; available: boolean }>();
  const visionModels = useMemo(
    () => modelOptions.filter((option) => option.supportsImages === true),
    [modelOptions],
  );
  const modelLabel = currentModel.name || currentModel.modelId;

  useEffect(() => {
    let request: AbortController | undefined;
    const check = () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const params = new URLSearchParams({ availability: "1" });
      if (cwd) params.set("cwd", cwd);
      void fetch("/api/vision-agent?" + params, { signal: controller.signal, cache: "no-store" })
        .then(async response => response.ok && (await response.json()).available === true)
        .then(available => { if (!controller.signal.aborted) setFallback({ cwd, available }); })
        .catch(() => { if (!controller.signal.aborted) setFallback({ cwd, available: false }); });
    };
    check();
    window.addEventListener("piora:vision-agent-changed", check);
    return () => {
      request?.abort();
      window.removeEventListener("piora:vision-agent-changed", check);
    };
  }, [cwd]);

  if (fallback?.cwd === cwd && fallback?.available) return null;

  return (
    <ActionNotice
      tone="warning"
      data-image-unsupported-warning="composer"
      className={styles.composer}
      actions={<ImageInputActions composer models={visionModels} disabled={disabled}
        target={{ provider: currentModel.provider, modelId: currentModel.modelId, focus: "imageInput" }}
        onOpenModels={onOpenModels} onSelectModel={onSelectModel} onRemove={onClearImages} />}
    >
      {t("chat.imageUnsupported.composerWarning", { model: modelLabel })}
    </ActionNotice>
  );
}

interface FailureCardProps {
  message: UserMessage;
  modelList?: ModelCatalogEntry[];
  disabled?: boolean;
  onOpenModels?: (target?: ModelSettingsFocusTarget) => void;
  onSelectModel?: (provider: string, modelId: string) => Promise<boolean>;
  onRetry?: () => Promise<void>;
  onRetryWithoutImages?: () => Promise<void>;
}

export function ImageUnsupportedFailureCard({
  message,
  modelList,
  disabled,
  onOpenModels,
  onSelectModel,
  onRetry,
  onRetryWithoutImages,
}: FailureCardProps) {
  const { t } = useI18n();

  const details = parseModelImageUnsupportedDetails(message.sendErrorDetails);
  const visionModels = useMemo(
    () => (modelList ?? []).filter(item => item.supportsImages === true).map(item => ({ ...item, modelId: item.id })),
    [modelList],
  );
  const imageCount = details?.imageCount
    ?? (Array.isArray(message.content)
      ? message.content.filter(block => block?.type === "image").length
      : message.recoveryDraft?.images?.length ?? 1);
  const displayName = details?.modelName === t("common.models") ? details.modelId : details?.modelName;
  const modelLabel = displayName && details?.provider && displayName !== details.provider
    ? `${displayName} (${modelProviderDisplayName({ provider: details.provider }, modelList)})`
    : displayName;
  const target = details?.provider && details.modelId
    ? { provider: details.provider, modelId: details.modelId, focus: "imageInput" as const }
    : undefined;
  const hasRemainingContent = Boolean(
    message.recoveryDraft
      ? (message.recoveryDraft.value.trim().length > 0 || (message.recoveryDraft.files?.length ?? 0) > 0)
      : (typeof message.content === "string"
          ? message.content.trim().length > 0
          : Array.isArray(message.content) && message.content.some((block) => block.type === "text" && block.text.trim().length > 0)),
  );

  return (
    <ActionNotice
      role="alert"
      data-image-unsupported-card="true"
      heading={t("chat.imageUnsupported.title")}
      actions={<ImageInputActions models={visionModels} disabled={disabled} target={target}
        onOpenModels={onOpenModels} onSelectModel={onSelectModel} onRetry={onRetry}
        onRemove={hasRemainingContent ? onRetryWithoutImages : undefined} />}
    >
      {modelLabel
        ? t("chat.imageUnsupported.body", { model: modelLabel, count: imageCount })
        : t("chat.imageUnsupported.bodyFallback", { count: imageCount })}
    </ActionNotice>
  );
}
