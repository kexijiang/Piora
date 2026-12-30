"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { hexToRgb } from "@/lib/three-wallpaper/presets";
import type { GeneratedTheme } from "@/lib/three-wallpaper/generated/contract";
import { installGeneratedTheme } from "@/lib/three-wallpaper/generated/storage";
import { downloadGeneratedTheme, useInstalledTheme, usePosterUrl } from "./useInstalledTheme";
import styles from "./GeneratedThemes.module.css";

export function GeneratedThemeCard({ theme, completedAt, onEdit }: {
  theme: GeneratedTheme;
  completedAt?: number;
  onEdit?: () => void;
}) {
  const { t } = useI18n();
  const { active, apply, restore, disabled, reducedMotion, motionOff, setMotionEnabled } = useInstalledTheme();
  const selected = active?.source === theme.source;
  const review = theme.review;
  const reviewNote = review && [
    review.reviewed && t(review.viaAgent ? "themeMaker.review.agent" : "themeMaker.review.count", { count: review.reviewed }),
    review.attempts && t("themeMaker.review.attempts", { count: review.attempts }),
    review.attempts && (review.selected ? t("themeMaker.review.selected", { round: review.selected }) : t("themeMaker.review.original")),
    t(`themeMaker.review.${review.status}`),
  ].filter(Boolean).join(" · ");
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [play, setPlay] = useState(() => Boolean(completedAt && Date.now() - completedAt < 90_000));
  const [poster, setPoster] = useState<Blob>();
  const [failure, setFailure] = useState<string>();
  const [installing, setInstalling] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const pending = useRef(false);
  const posterUrl = usePosterUrl(selected ? active.poster : poster);
  const preview = play && !selected && !(reducedMotion && poster);

  useEffect(() => {
    const el = box.current;
    if (!el || !preview) return;
    const observer = new IntersectionObserver(entries => setVisible(entries.some(e => e.isIntersecting)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [preview]);

  const install = useCallback(async (frame: Blob) => {
    pending.current = false;
    setStorageError(false);
    try {
      const record = await installGeneratedTheme(theme, frame);
      apply(record);
      setPlay(false);
    } catch {
      setStorageError(true);
    } finally {
      setInstalling(false);
    }
  }, [theme, apply]);

  const installRef = useRef(install);
  useEffect(() => { installRef.current = install; }, [install]);

  useEffect(() => {
    const container = box.current;
    if (!preview || !visible || !container) return;
    const controller = new AbortController();
    const { signal } = controller;
    const fail = (error?: string | null) => {
      if (signal.aborted) return;
      pending.current = false;
      setInstalling(false);
      setFailure(error || "WebGL");
      setPoster(undefined);
      setPlay(false);
    };
    const accent = hexToRgb(theme.accent);
    void import("@/lib/three-wallpaper/custom-script/mount-custom-script").then(({ mountCustomThreeScript }) =>
      mountCustomThreeScript({
        source: theme.source, signal, isDark: theme.mode === "dark", accentColor: accent, secondaryColor: accent,
        preview: { container, onPoster: frame => {
          if (signal.aborted) return;
          setPoster(frame);
          if (pending.current) void installRef.current(frame);
        } },
        onStatus: (status, message) => {
          if (status === "error" || status === "unsupported") fail(message);
        },
      })
    ).catch(() => fail());
    return () => controller.abort();
  }, [preview, visible, theme.source, theme.mode, theme.accent]);

  const installAndApply = () => {
    if (disabled || installing || failure) return;
    setInstalling(true);
    if (poster) void install(poster);
    else {
      // A restored history item can still be installed with a single click.
      // It must render a usable first frame in the same sandbox first.
      pending.current = true;
      setPlay(true);
    }
  };

  return <div className={styles.card} data-theme-result>
    {(preview || posterUrl) && <div className={styles.frame} style={{ backgroundImage: posterUrl ? `url("${posterUrl}")` : undefined }}>
      {preview && !poster && <span className={styles.loading} role="status">{t("themeMaker.loading")}</span>}
      <div ref={box} className={styles.preview} />
    </div>}
    <div className={styles.row}>
      <div className={styles.identity}>
        <strong>{theme.title}</strong>
        <span>{selected ? t("themeMaker.applied") : t(theme.mode === "dark" ? "themeMaker.dark" : "themeMaker.light")}</span>
      </div>
      <div className={styles.actions}>
        <button type="button" onClick={() => downloadGeneratedTheme(theme)}>{t("themeMaker.export")}</button>
        {failure && onEdit && <button type="button" onClick={onEdit}>{t("themeMaker.edit")}</button>}
        {selected && motionOff && !reducedMotion && <button type="button" disabled={disabled} onClick={() => setMotionEnabled(true)}>{t("themeMaker.motion")}</button>}
        {!selected && !(reducedMotion && poster) && <button type="button" disabled={installing} onClick={() => { setFailure(undefined); setPlay(!play); }}>
          {t(failure ? "themeMaker.retry" : preview ? "themeMaker.pause" : "themeMaker.preview")}
        </button>}
        {selected
          ? <button type="button" disabled={disabled} onClick={restore}>{t("themeMaker.restore")}</button>
          : <button type="button" data-install-theme className={styles.primary} disabled={disabled || installing || Boolean(failure)} onClick={installAndApply}>
              {t(installing ? "themeMaker.installing" : "themeMaker.install")}
            </button>}
      </div>
    </div>
    {theme.referenceCount && <p className={styles.note} data-theme-references>{t("themeMaker.references", { count: theme.referenceCount })}</p>}
    {theme.recovery && <p className={styles.note} data-theme-recovery>{t(`themeMaker.recovery.${theme.recovery}`)}</p>}
    {reviewNote && <p className={styles.note} data-theme-review>{reviewNote}</p>}
    {reducedMotion && posterUrl && <p className={styles.note}>{t("themeMaker.reduced")}</p>}
    {failure && <p className={styles.error} role="alert">{t("themeMaker.previewError")} {failure}</p>}
    {storageError && <p className={styles.error} role="alert">{t("themeMaker.storageError")}</p>}
  </div>;
}
