"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import { getRelativeFilePath } from "@/lib/file-paths";
import { previewFailure } from "@/lib/file-preview/open-linked-file";
import { PreviewActions } from "./PreviewShell";
import { getFileExt, PPT_PREVIEW_MAX_BYTES, type FileAccess } from "@/lib/file-types";
import type { PptPresentationPreview } from "@/lib/file-preview/pptx-types";
import { AliIcon } from "../AliIcon";
import { PptxSlideCanvas } from "./PptxSlideCanvas";
import styles from "./PptxViewer.module.css";
import {
  formatSize,
  getFileApiUrl,
  ReadOnlyNotice,
  type FileViewerProps,
} from "./shared";

type ViewMode = "scroll" | "slide";
type ZoomMode = "fit" | "manual";

const MIN_ZOOM = 0.35;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 0.15;
const EMBEDDED_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|bmp|svg\+xml);base64,[\da-z+/]+={0,2}$/i;

export function PptxViewer({ filePath, cwd, sourceSessionId, active = true }: FileViewerProps) {
  const { t } = useI18n();
  const [access, setAccess] = useState<FileAccess>("denied");
  const [watching, setWatching] = useState(false);
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [preview, setPreview] = useState<PptPresentationPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("scroll");
  const [currentSlide, setCurrentSlide] = useState(0);
  const [zoomMode, setZoomMode] = useState<ZoomMode>("fit");
  const [manualScale, setManualScale] = useState(1);
  const [showNotes, setShowNotes] = useState(false);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const slideCardRefs = useRef<Map<number, HTMLElement>>(new Map());

  const ext = getFileExt(filePath);
  const previewLabel = t("pptViewer.label", { format: ext.toUpperCase() });

  useEffect(() => {
    if (!active) return;

    const controller = new AbortController();
    const { signal } = controller;

    const loadPreview = async () => {
      setLoading(true);
      setError(null);

      try {
        const metaResp = await fetch(getFileApiUrl(filePath, "meta", sourceSessionId), {
          signal,
        });
        const metaData = (await metaResp.json().catch(() => ({}))) as { size?: number; error?: string; code?: string; access?: FileAccess };
        if (signal.aborted) return;
        if (!metaResp.ok || metaData.error) {
          setAccess("denied");
          throw new Error(t(previewFailure(metaResp.status, metaData.code)));
        }
        setAccess(metaData.access ?? "reference");
        if (typeof metaData.size === "number") {
          setSize(metaData.size);
          if (metaData.size > PPT_PREVIEW_MAX_BYTES) {
            setError(t("pptViewer.tooLarge"));
            return;
          }
        }

        const previewResp = await fetch(
          getFileApiUrl(filePath, "preview", sourceSessionId, bust ? { v: bust } : undefined),
          { signal },
        );
        if (signal.aborted) return;
        if (previewResp.status === 413) {
          setError(t("pptViewer.tooLarge"));
          return;
        }
        const data = (await previewResp.json().catch(() => ({}))) as Partial<PptPresentationPreview> & {
          error?: string;
          code?: string;
        };
        if (signal.aborted) return;
        if (!previewResp.ok || data.error || !Array.isArray(data.slides) || !Array.isArray(data.warnings) ||
            !Number.isFinite(data.slideWidth) || !Number.isFinite(data.slideHeight)) {
          if (previewResp.status === 403 || previewResp.status === 404) {
            setAccess("denied");
            throw new Error(t(previewFailure(previewResp.status, data.code)));
          }
          throw new Error(data.error ?? `HTTP ${previewResp.status}`);
        }

        const media = Object.fromEntries(Object.entries(data.media ?? {}).filter(
          ([, uri]) => typeof uri === "string" && EMBEDDED_IMAGE.test(uri),
        ));
        const loaded = { ...data, media } as PptPresentationPreview;
        setPreview(loaded);
        setCurrentSlide((prev) => Math.min(prev, Math.max(0, loaded.slides.length - 1)));
      } catch (cause: unknown) {
        if (signal.aborted) return;
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(t("pptViewer.loadFailed", { error: message }));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    void loadPreview();

    return () => controller.abort();
  }, [active, filePath, sourceSessionId, bust, t]);

  useEffect(() => {
    setWatching(false);
    if (!active) return;

    const es = new EventSource(getFileApiUrl(filePath, "watch", sourceSessionId));
    let closed = false;
    es.addEventListener("connected", () => { if (!closed) setWatching(true); });
    es.addEventListener("change", () => { if (!closed) setBust((b) => b + 1); });
    es.addEventListener("error", () => { if (!closed) setWatching(false); });
    return () => {
      closed = true;
      es.close();
    };
  }, [active, filePath, sourceSessionId]);

  const slides = useMemo(() => preview?.slides ?? [], [preview]);
  const totalSlides = slides.length;
  const showsStage = totalSlides > 0 && !error;
  const hasAnyNotes = useMemo(() => slides.some((slide) => slide.notes.trim().length > 0), [slides]);
  const currentHasNotes = showNotes && Boolean(slides[currentSlide]?.notes.trim());

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!active || !showsStage || !stage) return;

    const updateSize = () => {
      const css = getComputedStyle(stage);
      const width = stage.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      const height = stage.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
      setStageSize((prev) => prev.width === width && prev.height === height ? prev : { width, height });
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [active, showsStage, viewMode]);

  const fitScale = useMemo(() => {
    if (!preview || preview.slideWidth <= 0 || preview.slideHeight <= 0) return 1;
    const widthScale = Math.max(1, (stageSize.width || 640) - 2) / preview.slideWidth;
    const heightScale = viewMode === "slide" && stageSize.height > 0
      ? Math.max(1, stageSize.height - (currentHasNotes ? 140 : 28)) / preview.slideHeight
      : MAX_ZOOM;
    return Math.min(MAX_ZOOM, widthScale, heightScale);
  }, [preview, stageSize, viewMode, currentHasNotes]);

  const effectiveScale = zoomMode === "fit" ? fitScale : manualScale;

  const scrollToCard = useCallback((index: number) => {
    const stage = stageRef.current;
    const card = slideCardRefs.current.get(index);
    if (stage && card) stage.scrollTop = card.offsetTop - parseFloat(getComputedStyle(stage).paddingTop);
  }, []);

  const jumpToSlide = useCallback(
    (index: number) => {
      const clamped = Math.max(0, Math.min(totalSlides - 1, index));
      setCurrentSlide(clamped);
      if (viewMode === "scroll") scrollToCard(clamped);
    },
    [totalSlides, viewMode, scrollToCard],
  );

  const slideToRestore = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (viewMode === "scroll" && slideToRestore.current !== null) {
      scrollToCard(slideToRestore.current);
      slideToRestore.current = null;
    }
  }, [viewMode, scrollToCard]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!active || viewMode !== "slide" || totalSlides <= 1 || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, [role='textbox']"))) return;
    if (event.key === "ArrowLeft" || event.key === "PageUp") {
      event.preventDefault();
      jumpToSlide(currentSlide - 1);
    } else if (event.key === "ArrowRight" || event.key === "PageDown") {
      event.preventDefault();
      jumpToSlide(currentSlide + 1);
    }
  }

  const handleZoomOut = useCallback(() => {
    setZoomMode("manual");
    setManualScale(Math.max(MIN_ZOOM, Math.round((effectiveScale - ZOOM_STEP) * 100) / 100));
  }, [effectiveScale]);

  const handleZoomIn = useCallback(() => {
    setZoomMode("manual");
    setManualScale(Math.min(MAX_ZOOM, Math.round((effectiveScale + ZOOM_STEP) * 100) / 100));
  }, [effectiveScale]);

  const handleFitWidth = useCallback(() => {
    setZoomMode("fit");
  }, []);

  const isLegacyTextMode = preview?.warnings.includes("legacyPptTextMode") ?? false;
  const truncatedWarning = preview?.warnings.find((w) => w.startsWith("truncatedSlides:"));
  const truncatedCount = truncatedWarning ? Number.parseInt(truncatedWarning.split(":")[1] ?? "200", 10) : 200;

  const visibleSlides = useMemo(() => {
    if (!preview) return [];
    if (viewMode === "slide") {
      const target = preview.slides[currentSlide] ?? preview.slides[0];
      return target ? [{ slide: target, arrayIndex: currentSlide }] : [];
    }
    return preview.slides.map((slide, arrayIndex) => ({ slide, arrayIndex }));
  }, [preview, viewMode, currentSlide]);

  return (
    <div className={styles.viewer} data-ppt-viewer="true" onKeyDown={handleKeyDown}>
      <div className={styles.metaBar}>
        <span className={styles.filePath} title={filePath}>
          {getRelativeFilePath(filePath, cwd)}
        </span>
        <span className={`${styles.metaSpacer} ${styles.metaItem}`}>{previewLabel}</span>
        {preview ? (
          <span className={styles.metaItem}>
            {t("pptViewer.slidesCount", { count: totalSlides })}
          </span>
        ) : null}
        {size != null ? <span className={styles.metaItem}>{formatSize(size)}</span> : null}
        <PreviewActions filePath={filePath} sourceSessionId={sourceSessionId} access={access} active={active} />
        <span
          className={styles.liveBadge}
          title={watching ? t("i18n.liveSync") : t("i18n.notWatching")}
          style={{ color: watching ? "#4ade80" : "var(--text-dim)" }}
        >
          <span
            className={styles.liveDot}
            style={{
              background: watching ? "#4ade80" : "var(--border)",
              boxShadow: watching ? "0 0 4px #4ade80" : "none",
            }}
          />
          {watching ? "live" : "static"}
        </span>
      </div>

      <ReadOnlyNotice />

      {preview && totalSlides > 0 ? (
        <div className={styles.controlBar} role="toolbar" aria-label={previewLabel}>
          <div className={styles.segmented}>
            <button
              type="button"
              className={`${styles.segmentBtn}${viewMode === "scroll" ? ` ${styles.segmentBtnActive}` : ""}`}
              aria-pressed={viewMode === "scroll"}
              onClick={() => {
                if (viewMode === "slide") slideToRestore.current = currentSlide;
                setViewMode("scroll");
              }}
            >
              {t("pptViewer.scrollMode")}
            </button>
            <button
              type="button"
              className={`${styles.segmentBtn}${viewMode === "slide" ? ` ${styles.segmentBtnActive}` : ""}`}
              aria-pressed={viewMode === "slide"}
              onClick={() => setViewMode("slide")}
            >
              {t("pptViewer.slideMode")}
            </button>
          </div>

          <div className={styles.navGroup}>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => jumpToSlide(currentSlide - 1)}
              disabled={currentSlide <= 0}
              title={t("pptViewer.prevSlide")}
              aria-label={t("pptViewer.prevSlide")}
            >
              <AliIcon name="arrowleft" size={13} />
            </button>
            <select
              className={styles.slideSelect}
              aria-label={t("pptViewer.jumpToSlide")}
              value={currentSlide}
              onChange={(e) => jumpToSlide(Number(e.target.value))}
            >
              {slides.map((slide, idx) => (
                <option key={slide.index} value={idx}>
                  {t("pptViewer.slideIndex", { current: slide.index, total: totalSlides })}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => jumpToSlide(currentSlide + 1)}
              disabled={currentSlide >= totalSlides - 1}
              title={t("pptViewer.nextSlide")}
              aria-label={t("pptViewer.nextSlide")}
            >
              <AliIcon name="arrowright" size={13} />
            </button>
          </div>

          <div className={styles.zoomGroup}>
            {hasAnyNotes ? (
              <button
                type="button"
                className={`${styles.iconBtn}${showNotes ? ` ${styles.iconBtnActive}` : ""}`}
                aria-pressed={showNotes}
                onClick={() => setShowNotes((prev) => !prev)}
                title={t("pptViewer.notes")}
              >
                <AliIcon name="comment" size={13} />
                <span>{t("pptViewer.notes")}</span>
              </button>
            ) : null}

            <button
              type="button"
              className={styles.iconBtn}
              onClick={handleZoomOut}
              disabled={effectiveScale <= MIN_ZOOM + 0.01}
              title={t("pptViewer.zoomOut")}
              aria-label={t("pptViewer.zoomOut")}
            >
              <AliIcon name="minus" size={13} />
            </button>
            <span className={styles.zoomLabel} data-ppt-zoom-label="true">
              {Math.round(effectiveScale * 100)}%
            </span>
            <button
              type="button"
              className={styles.iconBtn}
              onClick={handleZoomIn}
              disabled={effectiveScale >= MAX_ZOOM - 0.01}
              title={t("pptViewer.zoomIn")}
              aria-label={t("pptViewer.zoomIn")}
            >
              <AliIcon name="plus" size={13} />
            </button>
            <button
              type="button"
              className={`${styles.iconBtn}${zoomMode === "fit" ? ` ${styles.iconBtnActive}` : ""}`}
              aria-pressed={zoomMode === "fit"}
              onClick={handleFitWidth}
              title={t("pptViewer.fitWidth")}
            >
              {t("pptViewer.fitWidth")}
            </button>
          </div>
        </div>
      ) : null}

      {isLegacyTextMode ? (
        <div className={styles.banner} role="note">
          <AliIcon name="info" size={13} />
          <span>{t("pptViewer.legacyNotice")}</span>
        </div>
      ) : null}

      {preview?.truncated ? (
        <div className={styles.banner} role="note">
          <AliIcon name="warning" size={13} />
          <span>{t("pptViewer.truncatedNotice", { count: truncatedCount })}</span>
        </div>
      ) : null}

      {preview?.warnings.includes("mediaBudgetExceeded") ? (
        <div className={styles.banner} role="note">{t("pptViewer.mediaLimited")}</div>
      ) : null}

      {loading && !preview ? (
        <div className={styles.stateBox}>{t("i18n.loading")}</div>
      ) : error ? (
        <div className={`${styles.stateBox} ${styles.errorBox}`}>{error}</div>
      ) : !preview || totalSlides === 0 ? (
        <div className={styles.stateBox}>{t("pptViewer.emptyPresentation")}</div>
      ) : (
        <div
          ref={stageRef}
          className={`${styles.stage}${viewMode === "slide" ? ` ${styles.stageSingle}` : ""}`}
          data-ppt-stage="true"
          tabIndex={0}
          role="region"
          aria-label={previewLabel}
        >
          {visibleSlides.map(({ slide, arrayIndex }) => {
            const slideScaledW = Math.max(1, Math.round(preview.slideWidth * effectiveScale));
            return (
              <section
                key={slide.index}
                ref={(node) => {
                  if (node) slideCardRefs.current.set(arrayIndex, node);
                  else slideCardRefs.current.delete(arrayIndex);
                }}
                className={styles.slideCard}
                data-ppt-slide-card={slide.index}
                style={{ width: slideScaledW + 2 }}
              >
                <div className={styles.slideHeader}>
                  <span>{t("pptViewer.slideIndex", { current: slide.index, total: totalSlides })}</span>
                  {slide.hidden ? (
                    <span className={styles.hiddenBadge}>{t("pptViewer.hiddenSlide")}</span>
                  ) : null}
                </div>
                <div className={styles.slideShadow}>
                  <PptxSlideCanvas
                    slide={slide}
                    media={preview.media}
                    slideWidth={preview.slideWidth}
                    slideHeight={preview.slideHeight}
                    scale={effectiveScale}
                    emptyLabel={t("pptViewer.emptySlide")}
                  />
                </div>
                {showNotes && slide.notes.trim().length > 0 ? (
                  <div className={styles.notesCard} data-ppt-slide-notes={slide.index}>
                    <div className={styles.notesTitle}>{t("pptViewer.notes")}</div>
                    <div>{slide.notes}</div>
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
