"use client";

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  extractHtmlDocumentTitle,
  HTML_PREVIEW_MOBILE_WIDTH,
  HTML_PREVIEW_SANDBOX,
} from "@/lib/file-preview/html-preview";
import { AliIcon } from "../AliIcon";
import { HtmlExportActions } from "./HtmlExportActions";
import styles from "./HtmlPreviewPane.module.css";

export interface HtmlPreviewPaneProps {
  html: string;
  title?: string;
  compact?: boolean;
  active?: boolean;
  showToolbar?: boolean;
  showExportActions?: boolean;
  viewport?: "full" | "mobile";
  onViewportChange?: (viewport: "full" | "mobile") => void;
  reloadKey?: number;
  resizing?: boolean;
}

export function HtmlPreviewPane({
  html,
  title,
  compact = false,
  active = true,
  showToolbar = true,
  showExportActions = true,
  viewport: controlledViewport,
  onViewportChange,
  reloadKey = 0,
  resizing = false,
}: HtmlPreviewPaneProps) {
  const { t } = useI18n();
  const [internalViewport, setInternalViewport] = useState<"full" | "mobile">("full");
  const [reloadCount, setReloadCount] = useState(0);
  const resolvedTitle = title || extractHtmlDocumentTitle(html) || t("i18n.htmlPreview");
  const viewport = controlledViewport ?? internalViewport;
  const setViewport = onViewportChange ?? setInternalViewport;
  const mobile = !compact && viewport === "mobile";

  return (
    <div className={styles.root} data-html-preview-pane="true">
      {showToolbar ? (
        <div className={styles.toolbar}>
          <div className={styles.titleGroup}>
            <span className={styles.title} title={resolvedTitle}>{resolvedTitle}</span>
            {mobile ? (
              <span className={styles.viewportTag}>{HTML_PREVIEW_MOBILE_WIDTH}px</span>
            ) : null}
          </div>
          <div className={styles.controls}>
            {!compact ? (
              <div className={styles.viewportSwitch} role="group" aria-label={t("htmlPreview.viewportMode")}>
                <button
                  type="button"
                  className={styles.viewportButton}
                  aria-pressed={viewport === "full"}
                  title={t("htmlPreview.desktopViewport")}
                  aria-label={t("htmlPreview.desktopViewport")}
                  onClick={() => setViewport("full")}
                >
                  <AliIcon name="desktop" size={13} />
                </button>
                <button
                  type="button"
                  className={styles.viewportButton}
                  aria-pressed={viewport === "mobile"}
                  title={t("htmlPreview.mobileViewport")}
                  aria-label={t("htmlPreview.mobileViewport")}
                  onClick={() => setViewport("mobile")}
                >
                  <AliIcon name="mobile" size={13} />
                </button>
              </div>
            ) : null}
            {active && showExportActions && !compact ? (
              <HtmlExportActions
                html={html}
                title={resolvedTitle}
                viewport={viewport}
                variant="viewer"
              />
            ) : null}
            <button
              type="button"
              className="file-viewer-icon-button"
              title={t("htmlPreview.reload")}
              aria-label={t("htmlPreview.reload")}
              onClick={() => setReloadCount((count) => count + 1)}
            >
              <AliIcon name="reload" size={13} />
            </button>
          </div>
        </div>
      ) : null}
      <div className={styles.stage} data-viewport={mobile ? "mobile" : "full"} data-resizing={resizing ? "true" : undefined}>
        <div className={styles.frameWrap} style={mobile ? { width: HTML_PREVIEW_MOBILE_WIDTH } : undefined}>
          {active && (
            <iframe
              key={`${reloadKey}:${reloadCount}`}
              srcDoc={html}
              sandbox={HTML_PREVIEW_SANDBOX}
              className={styles.iframe}
              title={resolvedTitle}
            />
          )}
        </div>
      </div>
    </div>
  );
}
