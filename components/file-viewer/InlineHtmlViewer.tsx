"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import { HtmlExportActions } from "./HtmlExportActions";
import { HtmlPreviewPane } from "./HtmlPreviewPane";
import { FileSourceView } from "./SourceCodeView";
import { formatSize, utf8ByteLength } from "./shared";
import { useHtmlCopy } from "./useHtmlCopy";

export interface InlineHtmlViewerProps {
  title: string;
  content: string;
  displayModeKey?: number;
  active?: boolean;
}

export const InlineHtmlViewer = memo(function InlineHtmlViewer({
  title,
  content,
  displayModeKey = 0,
  active = true,
}: InlineHtmlViewerProps) {
  const { t } = useI18n();
  const [sourceKey, setSourceKey] = useState<number | null>(null);
  const displayMode = sourceKey === displayModeKey ? "source" : "preview";
  const [viewport, setViewport] = useState<"full" | "mobile">("full");
  const [wrapLines, setWrapLines] = useState(false);
  const { copy, status } = useHtmlCopy();
  const [renderedHtml, setRenderedHtml] = useState(content);
  const latestHtml = useRef(content);
  const renderTimer = useRef<number | null>(null);

  useEffect(() => {
    latestHtml.current = content;
    if (content === renderedHtml || renderTimer.current !== null) return;
    // Updating srcdoc reloads the frame. Coalesce tokens without waiting for
    // a pause in the stream, which could otherwise leave the preview stale.
    renderTimer.current = window.setTimeout(() => {
      renderTimer.current = null;
      setRenderedHtml(latestHtml.current);
    }, 180);
  }, [content, renderedHtml]);

  useEffect(() => () => {
    if (renderTimer.current !== null) window.clearTimeout(renderTimer.current);
    renderTimer.current = null;
  }, []);

  const lineCount = useMemo(() => (content ? content.split("\n").length : 0), [content]);
  const metadata = useMemo(
    () => `html · ${t(lineCount === 1 ? "fileEditor.lineCountOne" : "fileEditor.lineCount", { count: lineCount })} · ${formatSize(utf8ByteLength(content))}`,
    [content, lineCount, t],
  );

  const copyLabel = t(status === "copied" ? "i18n.copied" : status === "failed" ? "htmlPreview.copyFailed" : "htmlPreview.copyHtml");

  return (
    <div
      className="file-viewer-shell"
      data-inline-html-viewer="true"
      style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}
    >
      <div
        className="file-viewer-toolbar"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "5px 12px",
          borderBottom: "1px solid var(--border)",
          fontSize: "var(--text-xs)",
          color: "var(--text-dim)",
          background: "var(--file-panel-surface, var(--bg))",
          flexShrink: 0,
        }}
      >
        <span className="file-viewer-path" title={title} style={{ minWidth: 0 }}>
          {title}
        </span>
        <span className="file-viewer-meta" title={metadata}>
          {t("htmlPreview.chatArtifactBadge")} · {metadata}
        </span>

        <div className="file-viewer-controls">
          <div className="file-viewer-mode-switch" role="group" aria-label={t("i18n.fileViewMode")}>
            {(["preview", "source"] as const).map((mode) => {
              const modeActive = displayMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setSourceKey(mode === "source" ? displayModeKey : null)}
                  aria-pressed={modeActive}
                  className="file-viewer-mode-button"
                  style={{
                    background: modeActive ? "var(--bg-selected)" : "transparent",
                    color: modeActive ? "var(--text)" : "var(--text-muted)",
                  }}
                >
                  {t(mode === "preview" ? "i18n.preview" : "i18n.source")}
                </button>
              );
            })}
          </div>

          <div className="file-viewer-actions">
            {displayMode === "source" ? (
              <button
                type="button"
                onClick={() => setWrapLines((value) => !value)}
                title={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
                aria-label={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
                aria-pressed={wrapLines}
                className="file-viewer-icon-button"
                style={{
                  background: wrapLines ? "var(--bg-selected)" : "transparent",
                  color: wrapLines ? "var(--text)" : "var(--text-muted)",
                }}
              >
                <AliIcon name="enter" size={14} />
              </button>
            ) : null}
            {active ? (
              <HtmlExportActions html={content} title={title} viewport={viewport} variant="viewer" includeHtmlDownload />
            ) : null}
            <button
              type="button"
              onClick={() => { void copy(content); }}
              title={copyLabel}
              aria-label={copyLabel}
              className="file-viewer-icon-button"
            >
              <AliIcon name={status === "copied" ? "check" : "copy"} size={14} />
            </button>
          </div>
        </div>
      </div>

      <div
        className="file-viewer-content"
        style={{
          flex: 1,
          minHeight: 0,
          overflow: displayMode === "source" ? "auto" : "hidden",
          background: "var(--file-panel-surface, var(--bg))",
        }}
      >
        <div hidden={displayMode !== "preview"} style={{ height: "100%" }}>
          <HtmlPreviewPane
            html={renderedHtml}
            title={title}
            viewport={viewport}
            onViewportChange={setViewport}
            showExportActions={false}
            active={active && displayMode === "preview"}
          />
        </div>
        {displayMode === "source" && <FileSourceView content={content} language="html" wrapLines={wrapLines} />}
      </div>
    </div>
  );
});
