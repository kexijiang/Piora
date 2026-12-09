"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import { HTML_PREVIEW_MOBILE_WIDTH } from "@/lib/file-preview/html-preview";
import { AliIcon } from "../AliIcon";
import { getFileIcon } from "../FileIcons";
import { HtmlExportActions } from "./HtmlExportActions";
import { HtmlPreviewPane } from "./HtmlPreviewPane";
import { FileSourceView } from "./SourceCodeView";
import { useHtmlCopy } from "./useHtmlCopy";
import styles from "./HtmlPreviewDialog.module.css";

const RESIZE_DIRECTIONS = ["n", "e", "s", "w", "ne", "se", "sw", "nw"] as const;
const MIN_DIALOG_WIDTH = 360;
const MIN_DIALOG_HEIGHT = 260;

export interface HtmlPreviewDialogProps {
  title: string;
  content: string;
  isStreaming?: boolean;
  onClose: () => void;
  onOpenInPanel?: () => void;
}

export function HtmlPreviewDialog({
  title,
  content,
  isStreaming = false,
  onClose,
  onOpenInPanel,
}: HtmlPreviewDialogProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [displayMode, setDisplayMode] = useState<"preview" | "source">("preview");
  const [viewport, setViewport] = useState<"full" | "mobile">("full");
  const [reloadCount, setReloadCount] = useState(0);
  const [wrapLines, setWrapLines] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [manualSize, setManualSize] = useState<{ width: number; height: number } | null>(null);
  const [resizing, setResizing] = useState(false);
  const resizeDrag = useRef<{ pointerId: number; x: number; y: number; width: number; height: number } | null>(null);
  const backdropPointerDown = useRef(false);
  const { copy, status } = useHtmlCopy();
  const [renderedHtml, setRenderedHtml] = useState(content);
  const latestHtml = useRef(content);
  const renderTimer = useRef<number | null>(null);
  const hasDesktopChrome = typeof window !== "undefined" && Boolean(window.piDesktop);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    latestHtml.current = content;
    if (content === renderedHtml || renderTimer.current !== null) return;
    // Coalesce streaming token bursts so the sandboxed iframe refreshes smoothly.
    renderTimer.current = window.setTimeout(() => {
      renderTimer.current = null;
      setRenderedHtml(latestHtml.current);
    }, 180);
  }, [content, renderedHtml]);

  useEffect(() => () => {
    if (renderTimer.current !== null) window.clearTimeout(renderTimer.current);
    renderTimer.current = null;
  }, []);

  if (typeof document === "undefined") return null;

  const copyLabel = t(status === "copied" ? "i18n.copied" : status === "failed" ? "htmlPreview.copyFailed" : "htmlPreview.copyHtml");
  const dialogStyle: CSSProperties | undefined = !maximized && manualSize
    ? { width: manualSize.width, height: manualSize.height }
    : undefined;

  return createPortal(
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      style={dialogStyle}
      data-html-preview-dialog="true"
      data-desktop-chrome={hasDesktopChrome ? "true" : undefined}
      data-maximized={maximized ? "true" : undefined}
      aria-label={t("htmlPreview.viewer")}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0 || event.target !== event.currentTarget) {
          backdropPointerDown.current = false;
          return;
        }
        const rect = event.currentTarget.getBoundingClientRect();
        backdropPointerDown.current =
          event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
      }}
      onPointerCancel={() => { backdropPointerDown.current = false; }}
      onClick={(event) => {
        const startedOnBackdrop = backdropPointerDown.current;
        backdropPointerDown.current = false;
        if (!startedOnBackdrop || event.target !== event.currentTarget || resizeDrag.current) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
          onClose();
        }
      }}
    >
      {!maximized && RESIZE_DIRECTIONS.map((direction) => (
        <div
          key={direction}
          className={styles.resizeHandle}
          data-html-resize-handle={direction}
          data-direction={direction}
          aria-hidden="true"
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary || !dialogRef.current) return;
            event.preventDefault();
            event.stopPropagation();
            backdropPointerDown.current = false;
            const rect = dialogRef.current.getBoundingClientRect();
            resizeDrag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, width: rect.width, height: rect.height };
            setResizing(true);
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const start = resizeDrag.current;
            if (!start || start.pointerId !== event.pointerId) return;
            // The modal stays centered; each dragged edge follows the pointer.
            const dx = (event.clientX - start.x) * 2;
            const dy = (event.clientY - start.y) * 2;
            setManualSize({
              width: Math.min(window.innerWidth - 32, Math.max(MIN_DIALOG_WIDTH, start.width + (direction.includes("e") ? dx : direction.includes("w") ? -dx : 0))),
              height: Math.min(window.innerHeight - (hasDesktopChrome ? 84 : 48), Math.max(MIN_DIALOG_HEIGHT, start.height + (direction.includes("s") ? dy : direction.includes("n") ? -dy : 0))),
            });
          }}
          onPointerUp={(event) => {
            if (resizeDrag.current?.pointerId !== event.pointerId) return;
            resizeDrag.current = null;
            setResizing(false);
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
          }}
          onPointerCancel={(event) => {
            if (resizeDrag.current?.pointerId !== event.pointerId) return;
            resizeDrag.current = null;
            setResizing(false);
          }}
          onLostPointerCapture={(event) => {
            if (resizeDrag.current?.pointerId !== event.pointerId) return;
            resizeDrag.current = null;
            setResizing(false);
          }}
        />
      ))}

      <div className={styles.layout}>
        <div className={styles.toolbar}>
          <div className={styles.titleGroup}>
            <span aria-hidden="true">{getFileIcon("artifact.html", 15)}</span>
            <span className={styles.title} title={title}>{title}</span>
            {displayMode === "preview" && viewport === "mobile" ? (
              <span className={styles.badge}>{HTML_PREVIEW_MOBILE_WIDTH}px</span>
            ) : null}
            {isStreaming ? (
              <span className={styles.badge}>{t("htmlPreview.streamingArtifact")}</span>
            ) : null}
          </div>

          <div className={styles.actions}>
            <div className={styles.segmented} role="group" aria-label={t("i18n.fileViewMode")}>
              {(["preview", "source"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={styles.segmentedButton}
                  aria-pressed={displayMode === mode}
                  onClick={() => setDisplayMode(mode)}
                >
                  {t(mode === "preview" ? "i18n.preview" : "i18n.source")}
                </button>
              ))}
            </div>

            {displayMode === "preview" ? (
              <>
                <div className={styles.segmented} role="group" aria-label={t("htmlPreview.viewportMode")}>
                  <button
                    type="button"
                    className={`${styles.segmentedButton} ${styles.segmentedIconButton}`}
                    aria-pressed={viewport === "full"}
                    title={t("htmlPreview.desktopViewport")}
                    aria-label={t("htmlPreview.desktopViewport")}
                    onClick={() => setViewport("full")}
                  >
                    <AliIcon name="desktop" size={13} />
                  </button>
                  <button
                    type="button"
                    className={`${styles.segmentedButton} ${styles.segmentedIconButton}`}
                    aria-pressed={viewport === "mobile"}
                    title={t("htmlPreview.mobileViewport")}
                    aria-label={t("htmlPreview.mobileViewport")}
                    onClick={() => setViewport("mobile")}
                  >
                    <AliIcon name="mobile" size={13} />
                  </button>
                </div>
                <button
                  type="button"
                  className="mermaid-zoom-icon-button"
                  title={t("htmlPreview.reload")}
                  aria-label={t("htmlPreview.reload")}
                  onClick={() => setReloadCount((count) => count + 1)}
                >
                  <AliIcon name="reload" size={13} />
                </button>
              </>
            ) : (
              <button
                type="button"
                className="mermaid-zoom-icon-button"
                title={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
                aria-label={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
                aria-pressed={wrapLines}
                style={{
                  background: wrapLines ? "var(--bg-selected)" : undefined,
                  color: wrapLines ? "var(--text)" : undefined,
                }}
                onClick={() => setWrapLines((value) => !value)}
              >
                <AliIcon name="enter" size={13} />
              </button>
            )}

            <HtmlExportActions
              html={content}
              title={title}
              viewport={viewport}
              variant="dialog"
              includeHtmlDownload
            />
            <button
              type="button"
              className="mermaid-zoom-icon-button"
              title={copyLabel}
              aria-label={copyLabel}
              onClick={() => { void copy(content); }}
            >
              <AliIcon name={status === "copied" ? "check" : "copy"} size={13} />
            </button>
            {onOpenInPanel ? (
              <button
                type="button"
                className="mermaid-zoom-icon-button"
                title={t("htmlPreview.openInPanel")}
                aria-label={t("htmlPreview.openInPanel")}
                onClick={onOpenInPanel}
              >
                <AliIcon name="layout" size={13} />
              </button>
            ) : null}

            <span className={styles.divider} aria-hidden="true" />

            <button
              type="button"
              className="mermaid-zoom-icon-button"
              title={t(maximized ? "htmlPreview.restoreViewer" : "htmlPreview.maximizeViewer")}
              aria-label={t(maximized ? "htmlPreview.restoreViewer" : "htmlPreview.maximizeViewer")}
              aria-pressed={maximized}
              onClick={() => setMaximized((value) => !value)}
            >
              <AliIcon name={maximized ? "collapse" : "expand"} size={13} />
            </button>
            <button
              type="button"
              className="mermaid-zoom-icon-button"
              title={t("i18n.close")}
              aria-label={t("i18n.close")}
              onClick={onClose}
            >
              <AliIcon name="close" size={13} />
            </button>
          </div>
        </div>

        <div className={styles.body} data-mode={displayMode}>
          <div hidden={displayMode !== "preview"} style={{ height: "100%" }}>
            <HtmlPreviewPane
              html={renderedHtml}
              title={title}
              showToolbar={false}
              viewport={viewport}
              reloadKey={reloadCount}
              resizing={resizing}
              active={displayMode === "preview"}
            />
          </div>
          {displayMode === "source" ? (
            <FileSourceView content={content} language="html" wrapLines={wrapLines} />
          ) : null}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
