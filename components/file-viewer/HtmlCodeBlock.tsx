"use client";

import { memo, useCallback, useEffect, useId, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  extractHtmlDocumentTitle,
  isStandaloneHtmlArtifact,
} from "@/lib/file-preview/html-preview";
import { AliIcon } from "../AliIcon";
import { getFileIcon } from "../FileIcons";
import { CodeBlock } from "../MermaidBlock";
import { HtmlPreviewDialog } from "./HtmlPreviewDialog";
import { useHtmlPreview } from "./HtmlPreviewProvider";
import { useHtmlCopy } from "./useHtmlCopy";
import styles from "./HtmlCodeBlock.module.css";

export interface HtmlCodeBlockProps {
  code: string;
  lang: string;
  tabId: string;
  isStreaming?: boolean;
}

export const HtmlCodeBlock = memo(function HtmlCodeBlock({
  code,
  lang,
  tabId,
  isStreaming = false,
}: HtmlCodeBlockProps) {
  const { t } = useI18n();
  const { openHtmlPreview, syncHtmlPreview, openPreviewIds, activePreviewId } = useHtmlPreview() ?? {};
  const sourceId = useId();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const { copy, status } = useHtmlCopy();
  const title = useMemo(
    () => extractHtmlDocumentTitle(code) ?? t("htmlPreview.artifactDefaultTitle"),
    [code, t],
  );
  const standaloneArtifact = useMemo(() => isStandaloneHtmlArtifact(code), [code]);
  const lineCount = useMemo(() => (code ? code.split("\n").length : 0), [code]);
  const previewIsOpen = openPreviewIds?.has(tabId);
  const isActivePanelPreview = activePreviewId === tabId;
  const isActivePreview = dialogOpen || isActivePanelPreview;

  useEffect(() => {
    if (previewIsOpen) syncHtmlPreview?.({ id: tabId, title, html: code });
  }, [code, previewIsOpen, syncHtmlPreview, tabId, title]);

  const handleOpenDialog = useCallback(() => {
    setDialogOpen(true);
  }, []);

  const handleOpenInPanel = useCallback(() => {
    setDialogOpen(false);
    openHtmlPreview?.({ id: tabId, title, html: code });
  }, [code, openHtmlPreview, tabId, title]);

  const dialog = dialogOpen ? (
    <HtmlPreviewDialog
      title={title}
      content={code}
      isStreaming={isStreaming}
      onClose={() => setDialogOpen(false)}
      onOpenInPanel={openHtmlPreview ? handleOpenInPanel : undefined}
    />
  ) : null;

  if (!standaloneArtifact) {
    const previewButton = (
      <button
        type="button"
        onClick={handleOpenDialog}
        title={t("htmlPreview.openViewer")}
        aria-label={t("htmlPreview.openViewer")}
        aria-haspopup="dialog"
        aria-expanded={dialogOpen}
        className={["markdown-code-action", styles.inlineAction, isActivePreview ? "is-active" : ""].filter(Boolean).join(" ")}
        data-html-preview-trigger="inline"
      >
        <AliIcon name="eye" size={12} />
        <span>{t(isActivePreview ? "htmlPreview.previewing" : "i18n.preview")}</span>
      </button>
    );
    return (
      <>
        <CodeBlock code={code} lang={lang} headerAction={previewButton} />
        {dialog}
      </>
    );
  }

  const lineLabel = t(lineCount === 1 ? "fileEditor.lineCountOne" : "fileEditor.lineCount", { count: lineCount });
  const statusHint = isStreaming
    ? t("htmlPreview.streamingArtifact")
    : dialogOpen
      ? t("htmlPreview.previewingInDialog")
      : isActivePanelPreview
        ? t("htmlPreview.previewingInPanel")
        : t("htmlPreview.clickToPreview");

  return (
    <>
      <div
        className={styles.card}
        data-html-artifact-card="true"
        data-active-preview={isActivePreview ? "true" : undefined}
      >
        <div className={styles.headerRow}>
          <button
            type="button"
            className={styles.previewTrigger}
            onClick={handleOpenDialog}
            title={t("htmlPreview.openViewer")}
            aria-haspopup="dialog"
            aria-expanded={dialogOpen}
            data-html-preview-trigger="card"
          >
            <span className={styles.iconBadge} aria-hidden="true">
              {getFileIcon("artifact.html", 17)}
            </span>
            <span className={styles.meta}>
              <span className={styles.title}>{title}</span>
              <span className={styles.subtitle}>
                HTML · {lineLabel} · {statusHint}
              </span>
            </span>
            <span className={styles.previewPill} aria-hidden="true">
              <AliIcon name="eye" size={13} />
              <span>{t(isActivePreview ? "htmlPreview.previewing" : "i18n.preview")}</span>
            </span>
          </button>

          <div className={styles.actions}>
            <button
              type="button"
              className={["markdown-code-action", styles.inlineAction, showSource ? "is-active" : ""].filter(Boolean).join(" ")}
              aria-expanded={showSource}
              aria-controls={sourceId}
              onClick={() => setShowSource((value) => !value)}
            >
              <AliIcon name="code" size={12} />
              <span>{t(showSource ? "htmlPreview.hideSource" : "htmlPreview.showSource")}</span>
            </button>
            <button
              type="button"
              className="markdown-code-action"
              onClick={() => { void copy(code); }}
            >
              {t(status === "copied" ? "i18n.copied" : status === "failed" ? "htmlPreview.copyFailed" : "i18n.copy")}
            </button>
          </div>
        </div>

        <div id={sourceId} className={styles.sourceWrap} hidden={!showSource}>
          {showSource && <CodeBlock code={code} lang={lang} />}
        </div>
      </div>
      {dialog}
    </>
  );
});
